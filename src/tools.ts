import fs from "node:fs";
import path from "node:path";
import { AgentError, type AgentClient } from "./agent.js";
import { safeJsonParse } from "./json.js";
import type { CallLogger } from "./logger.js";
import type { OpenAIRealtimeClient, RealtimeEvent } from "./openai.js";

type CallContext = { callSid: string | null; streamSid: string | null };

function parseArguments(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const parsed = safeJsonParse<unknown>(value);
  return parsed.ok ? parsed.value : { raw: value };
}

// A single response can request several tools. Submit all results before
// asking the model to continue, unless the caller hung up during a query.
export async function handleToolCalls(opts: {
  response?: RealtimeEvent["response"];
  openai: OpenAIRealtimeClient;
  agent: AgentClient | null;
  logger: CallLogger;
  call?: CallContext;
  isClosed: () => boolean;
}): Promise<boolean> {
  const { response, openai, agent, logger, call, isClosed } = opts;
  if (response?.status === "cancelled" || !Array.isArray(response?.output)) return false;

  let continued = false;
  for (const item of response.output) {
    if (isClosed()) return false;
    if (item?.type !== "function_call" || typeof item.call_id !== "string") continue;
    const args = parseArguments(item.arguments);
    let output: unknown;
    if (item.name === "save_call_report") {
      const reportPath = path.join(logger.dir, "report.json");
      fs.writeFileSync(reportPath, JSON.stringify({ t: new Date().toISOString(), args }, null, 2));
      output = { ok: true, path: reportPath };
    } else if (item.name === "query_agent") {
      if (!agent) {
        // The simulator historically wraps this result as a successful tool call.
        const missing = { error: "No agent configured" };
        output = call ? missing : { ok: true, result: missing };
      } else {
        try {
          const fields = typeof args === "object" && args !== null ? args : { args };
          const result = await agent.query(call ? { ...fields, call } : { ...fields });
          output = { ok: true, result };
        } catch (err) {
          if (isClosed()) return false;
          const detail =
            err instanceof AgentError
              ? err.detail
              : err instanceof Error
                ? err.message
                : String(err);
          logger.event("vox", { type: "tool.error", error: detail });
          output = {
            ok: false,
            error: err instanceof AgentError ? err.message : "Agent request failed",
          };
        }
      }
    } else {
      continue;
    }

    if (isClosed()) return false;
    openai.send({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: item.call_id, output: JSON.stringify(output) },
    });
    continued = true;
  }
  if (!continued || isClosed()) return false;
  openai.send(
    call
      ? { type: "response.create" }
      : { type: "response.create", response: { output_modalities: ["audio"] } },
  );
  return true;
}
