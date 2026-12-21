import fs from "node:fs";
import path from "node:path";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { createAgentClient } from "./agent.js";
import { createSessionConfig } from "./session.js";
import { handleToolCalls } from "./tools.js";
import type { VoxConfig } from "./config.js";
import { createCallLogger } from "./logger.js";
import { connectOpenAIRealtime, type OpenAIRealtimeClient, type RealtimeEvent } from "./openai.js";
import { base64ByteLength, createOutboundPlaybackTracker } from "./playback.js";
import { twimlForStream, wsUrlFromPublicBase } from "./twiml.js";

type StartServerOpts = {
  host: string;
  port: number;
  config: VoxConfig;
};

type TwilioInboundMessage = {
  event: string;
  streamSid?: string;
  start?: { streamSid?: string; callSid?: string };
  media?: { payload?: string; timestamp?: string };
  mark?: { name?: string };
};

type TwilioOutboundMessage =
  | { event: "media"; streamSid: string; media: { payload: string } }
  | { event: "mark"; streamSid: string; mark: { name: string } }
  | { event: "clear"; streamSid: string };

export async function startServer({ host, port, config }: StartServerOpts): Promise<void> {
  fs.mkdirSync(config.logDir, { recursive: true });

  const app = await createVoxApp(config);
  await app.listen({ host, port });
  process.stdout.write(`vox serve listening on http://${host}:${port}\n`);
}

export async function createVoxApp(config: VoxConfig): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  app.addContentTypeParser("application/x-www-form-urlencoded", (_req, _body, done) => done(null));

  app.get("/health", async () => ({ ok: true }));

  app.route({
    method: ["GET", "POST"],
    url: "/twiml",
    handler: async (_req, reply) => {
      if (!config.publicBaseUrl) {
        return reply
          .code(500)
          .type("text/plain")
          .send("Missing VOX_PUBLIC_BASE_URL (must be a public https URL Twilio can reach).");
      }

      const wsUrl = wsUrlFromPublicBase(config.publicBaseUrl, "/twilio");
      const xml = twimlForStream(wsUrl);
      return reply.type("text/xml").send(xml);
    },
  });

  app.get("/twilio", { websocket: true }, (connection) => {
    void handleTwilioSocket({ socket: connection, config }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`vox: call bridge failed: ${msg}\n`);
      try {
        connection.close(1011, "Call bridge failed");
      } catch {
        // ignore
      }
    });
  });

  return app;
}

export async function handleTwilioSocket(opts: {
  socket: {
    on(event: "message" | "close", handler: (data: unknown) => void): void;
    send(message: string): void;
    close(code: number, reason: string): void;
  };
  config: VoxConfig;
  connect?: typeof connectOpenAIRealtime;
  createLogger?: typeof createCallLogger;
}): Promise<void> {
  const { socket, config } = opts;
  const connect = opts.connect ?? connectOpenAIRealtime;
  const createLogger = opts.createLogger ?? createCallLogger;

  let streamSid: string | null = null;
  let callSid: string | null = null;

  const logId = `call_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const logger = createLogger(config.logDir, logId);
  logger.event("vox", { type: "twilio.ws.connected" });

  const earlyMessages = createEarlyTwilioMessageBuffer();
  socket.on("message", earlyMessages.capture);

  const agent = createAgentClient(config);

  let sessionReady = false;
  const playback = createOutboundPlaybackTracker();
  let closed = false;
  let openaiForCleanup: OpenAIRealtimeClient | null = null;
  const openaiConnectController = new AbortController();

  const cleanupCall = () => {
    if (closed) return;
    closed = true;
    playback.clear();
    try {
      if (openaiForCleanup) openaiForCleanup.close();
      else openaiConnectController.abort();
    } catch {
      // ignore
    }
    try {
      agent?.close();
    } catch {
      // ignore
    }
    logger.close();
  };

  // Register before the provider handshake: Twilio can disconnect while
  // connectOpenAIRealtime() is still pending.
  socket.on("close", () => {
    if (closed) return;
    logger.event("vox", { type: "twilio.ws.closed" });
    cleanupCall();
  });

  let openai: OpenAIRealtimeClient;
  try {
    openai = await connect({
      apiKey: config.openaiApiKey,
      model: config.openaiRealtimeModel,
      url: config.openaiRealtimeUrl ?? undefined,
      signal: openaiConnectController.signal,
    });
  } catch (err) {
    if (closed) return;
    const message = err instanceof Error ? err.message : String(err);
    logger.event("vox", { type: "openai.ws.connect_failed", error: message });
    process.stderr.write(`vox: realtime connection failed: ${message}\n`);
    cleanupCall();
    try {
      socket.close(1011, "Realtime connection failed");
    } catch {
      // ignore
    }
    return;
  }

  if (closed) {
    openai.close();
    return;
  }
  openaiForCleanup = openai;

  const audioQueue: string[] = [];
  const outboundAudioQueue: { itemId: string | null; payload: string }[] = [];
  const flushAudioQueue = () => {
    if (!sessionReady) return;
    while (audioQueue.length) {
      const payload = audioQueue.shift();
      if (!payload) continue;
      openai.send({ type: "input_audio_buffer.append", audio: payload });
    }
  };

  const sendTwilio = (msg: TwilioOutboundMessage) => {
    socket.send(JSON.stringify(msg));
  };

  const sendAssistantAudio = (itemId: string | null, payload: string) => {
    if (!streamSid) {
      outboundAudioQueue.push({ itemId, payload });
      return;
    }
    const mark = playback.onOutboundAudio(itemId, base64ByteLength(payload));
    sendTwilio({ event: "media", streamSid, media: { payload } });
    sendTwilio({ event: "mark", streamSid, mark: { name: mark.name } });
  };

  const syncInterruptedPlayback = () => {
    const interruption = playback.interruption();
    if (interruption.truncation) {
      openai.send({
        type: "conversation.item.truncate",
        item_id: interruption.truncation.itemId,
        content_index: 0,
        audio_end_ms: interruption.truncation.audioEndMs,
      });
    }
    for (const itemId of interruption.deleteItemIds) {
      openai.send({ type: "conversation.item.delete", item_id: itemId });
    }
    playback.clear();
    if (streamSid) sendTwilio({ event: "clear", streamSid });
  };

  // A mid-call OpenAI disconnect must end the Twilio call too; otherwise the
  // caller sits in dead air on a bridge that can no longer answer, and the
  // agent client and logger leak until Twilio gives up.
  openai.onClose(({ code, reason }) => {
    if (closed) return;
    logger.event("vox", { type: "openai.ws.closed", code, reason });
    cleanupCall();
    try {
      socket.close(1011, "Realtime connection closed");
    } catch {
      // ignore
    }
  });
  if (closed) return;

  openai.onServerEvent((rawEvt) => {
    if (closed) return;
    const evt = rawEvt as RealtimeEvent;
    logger.event("openai", evt);

    const type = typeof evt?.type === "string" ? evt.type : "";

    if (type === "session.created") {
      openai.send({
        type: "session.update",
        session: createSessionConfig(config, "call"),
      });
      return;
    }

    if (type === "session.updated") {
      sessionReady = true;
      flushAudioQueue();
      if (config.initialGreeting) {
        openai.send({
          type: "response.create",
          response: createInitialGreetingResponse(config.initialGreeting),
        });
      }
      return;
    }

    if (type === "input_audio_buffer.speech_started") {
      syncInterruptedPlayback();
      return;
    }

    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      const delta = evt?.delta ?? evt?.audio?.delta ?? null;
      const itemId = evt?.item_id ?? evt?.itemId ?? null;
      if (typeof delta === "string" && delta.length > 0) {
        sendAssistantAudio(typeof itemId === "string" ? itemId : null, delta);
      }
      return;
    }

    // Audio completion can precede Twilio playback. Keep marks until acknowledged.
    if (type === "response.done") {
      void handleToolCalls({
        response: evt.response,
        openai,
        agent,
        logger,
        call: { callSid, streamSid },
        isClosed: () => closed,
      }).catch((err) => {
        if (closed) return;
        logger.event("vox", {
          type: "tool.error",
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  });

  const startedAt = new Date().toISOString();
  const writeCallMeta = () => {
    try {
      fs.writeFileSync(
        path.join(logger.dir, "meta.json"),
        JSON.stringify({ startedAt, callSid, streamSid }, null, 2),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`vox: call metadata write failed for ${logId}: ${message}\n`);
    }
  };

  const handleTwilioMessage = (text: string) => {
    if (closed) return;
    let msg: TwilioInboundMessage;
    try {
      msg = JSON.parse(text) as TwilioInboundMessage;
    } catch {
      return;
    }
    if (!msg) return;
    logger.event("twilio", msg);

    if (msg.event === "start") {
      streamSid = msg.start?.streamSid ?? msg.streamSid ?? null;
      callSid = msg.start?.callSid ?? null;
      logger.event("vox", { type: "twilio.start", streamSid, callSid });
      writeCallMeta();
      if (streamSid && outboundAudioQueue.length) {
        for (const chunk of outboundAudioQueue.splice(0, outboundAudioQueue.length)) {
          sendAssistantAudio(chunk.itemId, chunk.payload);
        }
      }
      return;
    }

    if (msg.event === "media") {
      // Twilio media timestamps are the presentation clock (ms from stream
      // start); they advance in real time and drive barge-in truncation.
      playback.onInboundMedia(Number(msg.media?.timestamp));
      const payload = msg.media?.payload;
      if (typeof payload !== "string") return;
      audioQueue.push(payload);
      if (audioQueue.length > 200) audioQueue.splice(0, audioQueue.length - 200);
      flushAudioQueue();
      return;
    }

    if (msg.event === "mark") {
      playback.onMark(String(msg.mark?.name ?? ""));
      return;
    }

    if (msg.event === "stop") {
      logger.event("vox", { type: "twilio.stop" });
      cleanupCall();
      return;
    }
  };

  // Stop early buffering, replay buffered messages, then handle live messages.
  earlyMessages.drain(handleTwilioMessage);
  socket.on("message", (data) => {
    const text = decodeSocketData(data);
    handleTwilioMessage(text);
  });

  // persist some call metadata for debugging. A start event that arrives
  // after this first write updates the same file.
  writeCallMeta();
}

function decodeSocketData(data: unknown): string {
  return Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
}

export function createEarlyTwilioMessageBuffer() {
  const messages: string[] = [];
  let buffering = true;
  return {
    capture(data: unknown) {
      if (!buffering) return false;
      messages.push(decodeSocketData(data));
      return true;
    },
    drain(handler: (text: string) => void) {
      buffering = false;
      for (const text of messages) handler(text);
      messages.length = 0;
    },
    get size() {
      return messages.length;
    },
  };
}

export function createInitialGreetingResponse(initialGreeting: string) {
  return {
    instructions: `Say exactly the following and nothing else: "${initialGreeting}"`,
    output_modalities: ["audio"],
  };
}
