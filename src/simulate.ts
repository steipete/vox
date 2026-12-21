import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { createAgentClient } from "./agent.js";
import { createSessionConfig } from "./session.js";
import { handleToolCalls } from "./tools.js";
import { mulawToPcm16 } from "./audio/mulaw.js";
import { wavFromPcm16le } from "./audio/wav.js";
import type { VoxConfig } from "./config.js";
import { createCallLogger } from "./logger.js";
import { connectOpenAIRealtime, type OpenAIRealtimeClient, type RealtimeEvent } from "./openai.js";

export function createSimulateAudioResponse(instructions?: string) {
  return {
    ...(instructions ? { instructions } : {}),
    output_modalities: ["audio"],
  };
}

export async function runSimulate(opts: {
  config: VoxConfig;
  outDir: string;
  playAudio: boolean;
}): Promise<void> {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const id = `simulate_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const logger = createCallLogger(opts.outDir, id);

  const agent = createAgentClient(opts.config);

  let sessionReady = false;
  let responseInFlight = false;
  let pendingAudioMulaw: Buffer[] = [];
  let lastAssistantText = "";
  let closed = false;
  let rl: readline.Interface | null = null;
  let openaiForCleanup: OpenAIRealtimeClient | null = null;
  const openaiConnectController = new AbortController();

  const closeAll = () => {
    if (closed) return;
    closed = true;
    try {
      rl?.close();
    } catch {
      // ignore
    }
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
    try {
      logger.close();
    } catch {
      // ignore
    }
  };

  process.on("SIGINT", () => {
    closeAll();
    process.exit(0);
  });

  let openai: OpenAIRealtimeClient;
  try {
    openai = await connectOpenAIRealtime({
      apiKey: opts.config.openaiApiKey,
      model: opts.config.openaiRealtimeModel,
      url: opts.config.openaiRealtimeUrl ?? undefined,
      signal: openaiConnectController.signal,
    });
  } catch (err) {
    if (closed) return;
    const message = err instanceof Error ? err.message : String(err);
    logger.event("vox", { type: "openai.ws.connect_failed", error: message });
    closeAll();
    throw err;
  }

  if (closed) {
    openai.close();
    return;
  }
  openaiForCleanup = openai;

  const playWav = async (wavPath: string) => {
    if (!opts.playAudio) return;
    const platform = os.platform();
    const cmd = platform === "darwin" ? "afplay" : platform === "linux" ? "aplay" : null;
    if (!cmd) {
      process.stderr.write(`vox simulate: audio playback not supported on platform ${platform}\n`);
      return;
    }
    await new Promise<void>((resolve) => {
      const p = spawn(cmd, [wavPath], { stdio: "ignore" });
      p.on("exit", () => resolve());
      p.on("error", () => resolve());
    });
  };

  const flushAudioToFile = async () => {
    if (!pendingAudioMulaw.length) return;
    const mulawBytes = Buffer.concat(pendingAudioMulaw);
    pendingAudioMulaw = [];
    const pcm = mulawToPcm16(mulawBytes);
    const wav = wavFromPcm16le(pcm, 8000);
    const wavPath = path.join(logger.dir, `assistant_${Date.now()}.wav`);
    fs.writeFileSync(wavPath, wav);
    await playWav(wavPath);
  };

  const sendUserText = (text: string) => {
    openai.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text }],
      },
    });
    openai.send({ type: "response.create", response: createSimulateAudioResponse() });
    responseInFlight = true;
  };

  openai.onServerEvent((rawEvt) => {
    if (closed) return;
    const evt = rawEvt as RealtimeEvent;
    logger.event("openai", evt);
    const type = typeof evt?.type === "string" ? evt.type : "";

    if (type === "session.created") {
      openai.send({
        type: "session.update",
        session: createSessionConfig(opts.config, "simulate"),
      });
      return;
    }

    if (type === "session.updated") {
      sessionReady = true;
      if (opts.config.initialGreeting) {
        openai.send({
          type: "response.create",
          response: createSimulateAudioResponse(opts.config.initialGreeting),
        });
        responseInFlight = true;
      }
      return;
    }

    if (
      type === "response.output_text.delta" ||
      type === "response.text.delta" ||
      type === "response.output_audio_transcript.delta" ||
      type === "response.audio_transcript.delta"
    ) {
      const delta = evt?.delta ?? evt?.text?.delta ?? "";
      if (typeof delta === "string" && delta.length) {
        if (!lastAssistantText.length) process.stdout.write("assistant> ");
        process.stdout.write(delta);
        lastAssistantText += delta;
      }
      return;
    }

    if (
      type === "response.output_text.done" ||
      type === "response.text.done" ||
      type === "response.output_audio_transcript.done" ||
      type === "response.audio_transcript.done"
    ) {
      if (lastAssistantText.length) process.stdout.write("\n");
      lastAssistantText = "";
      return;
    }

    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      const delta = evt?.delta ?? evt?.audio?.delta ?? null;
      if (typeof delta === "string" && delta.length) {
        pendingAudioMulaw.push(Buffer.from(delta, "base64"));
      }
      return;
    }

    if (type === "response.done") {
      responseInFlight = true;
      void (async () => {
        const continued = await handleToolCalls({
          response: evt.response,
          openai,
          agent,
          logger,
          isClosed: () => closed,
        });
        if (closed) return;
        if (!continued) responseInFlight = false;
        await flushAudioToFile();
      })().catch((err) => {
        if (closed) return;
        process.stderr.write(
          `vox simulate: response handling failed: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exitCode = 1;
        closeAll();
      });
      return;
    }
  });

  rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  openai.onClose(({ code, reason }) => {
    if (closed) return;
    process.stderr.write(
      `vox simulate: realtime connection closed (${code}${reason ? `: ${reason}` : ""})\n`,
    );
    process.exitCode = 1;
    closeAll();
  });
  if (closed) return;

  process.stdout.write("vox simulate: type messages and press enter (Ctrl+C to quit)\n");

  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    if (!sessionReady) {
      process.stderr.write("vox simulate: session not ready yet\n");
      return;
    }
    if (responseInFlight) {
      process.stderr.write("vox simulate: response in flight; wait for completion\n");
      return;
    }
    sendUserText(text);
  });
}
