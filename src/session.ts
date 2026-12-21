import type { VoxConfig } from "./config.js";

export function createSessionConfig(config: VoxConfig, mode: "call" | "simulate") {
  const live = mode === "call";
  return {
    type: "realtime",
    instructions: live
      ? "You are Vox, a natural-sounding phone agent. Keep responses short (<= 2 sentences), ask one question at a time, and prefer confirming numbers/names. When you need information or actions, call the `query_agent` tool. If a tool call takes time, say a brief filler like 'One moment' and then continue. Avoid long lists."
      : "You are Vox in a local simulation. Respond naturally but concisely. Prefer calling `query_agent` for facts/actions.",
    audio: {
      input: {
        format: { type: config.openaiInputAudioType },
        turn_detection: live
          ? { type: "server_vad", create_response: true, interrupt_response: true }
          : { type: "server_vad", create_response: false },
        transcription: config.openaiTranscriptionModel
          ? { model: config.openaiTranscriptionModel }
          : undefined,
      },
      output: {
        format: { type: config.openaiOutputAudioType },
        voice: config.openaiRealtimeVoice ?? undefined,
      },
    },
    tools: [
      {
        type: "function",
        name: "query_agent",
        description: "Query the local/internal agent for facts, actions, or structured answers.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            question: { type: "string", description: "What you want to ask the internal agent." },
            context: { type: "object", description: "Optional context for the internal agent." },
          },
          required: ["question"],
        },
      },
      {
        type: "function",
        name: "save_call_report",
        description: "Persist a final call report to disk.",
        parameters: {
          type: "object",
          additionalProperties: true,
          properties: {
            report: live
              ? { type: "object", description: "Arbitrary JSON report." }
              : { type: "object" },
          },
          required: ["report"],
        },
      },
    ],
    tool_choice: "auto",
  };
}
