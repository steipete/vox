import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { VoxConfig } from "../src/config.js";
import type { CallLogger } from "../src/logger.js";

export function config(overrides: Partial<VoxConfig> = {}): VoxConfig {
  return {
    openaiApiKey: "test",
    openaiRealtimeModel: "gpt-realtime",
    openaiRealtimeVoice: "marin",
    openaiRealtimeUrl: null,
    openaiInputAudioType: "audio/pcmu",
    openaiOutputAudioType: "audio/pcmu",
    openaiTranscriptionModel: "gpt-4o-transcribe",
    publicBaseUrl: new URL("https://vox.example.com"),
    agentUrl: null,
    agentCmd: null,
    agentTimeoutMs: 10_000,
    logDir: path.join(os.tmpdir(), `vox-test-${Date.now()}-${Math.random().toString(16).slice(2)}`),
    initialGreeting: null,
    twilioAccountSid: null,
    twilioAuthToken: null,
    ...overrides,
  };
}

export function fakeOpenAI() {
  const sent: any[] = [];
  const outgoing = new EventEmitter();
  let closeCount = 0;
  let handler: ((evt: unknown) => void) | null = null;
  let closeHandler: ((info: { code: number; reason: string }) => void) | null = null;
  return {
    sent,
    followUp: () => once(outgoing, "response.create", { signal: AbortSignal.timeout(5000) }),
    get closeCount() {
      return closeCount;
    },
    connect: async () => ({
      send: (evt: unknown) => {
        sent.push(evt);
        if (typeof evt === "object" && evt && "type" in evt && evt.type === "response.create")
          outgoing.emit("response.create");
      },
      close: () => {
        closeCount += 1;
      },
      onServerEvent: (h: (evt: unknown) => void) => {
        handler = h;
      },
      onClose: (h: (info: { code: number; reason: string }) => void) => {
        closeHandler = h;
      },
    }),
    emit: (evt: unknown) => handler?.(evt),
    emitConnectionClose: (info: { code: number; reason: string }) => closeHandler?.(info),
  };
}

export function strictLogger() {
  const state = {
    closeCount: 0,
    lateEventCount: 0,
    events: [] as { source: string; payload: any }[],
  };
  return {
    state,
    create(baseDir: string, id: string): CallLogger {
      const dir = path.join(baseDir, id);
      fs.mkdirSync(dir, { recursive: true });
      let closed = false;
      return {
        dir,
        event(source, payload) {
          if (closed) {
            state.lateEventCount += 1;
            return;
          }
          state.events.push({ source, payload });
        },
        close() {
          state.closeCount += 1;
          closed = true;
        },
      };
    },
  };
}

export function fakeSocket() {
  const events = new EventEmitter();
  const sent: string[] = [];
  const closes: unknown[][] = [];
  return {
    sent,
    get closeCount() {
      return closes.length;
    },
    get closeArgs() {
      return closes.at(-1);
    },
    socket: {
      on: events.on.bind(events),
      send: (message: string) => sent.push(message),
      close: (...args: unknown[]) => closes.push(args),
    },
    emitMessage: (data: string | Buffer) => events.emit("message", data),
    emitClose: () => events.emit("close"),
  };
}
