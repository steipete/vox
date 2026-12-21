import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createInterface } from "node:readline";
import type { VoxConfig } from "./config.js";
import { safeJsonParse } from "./json.js";

export type AgentClient = {
  query: (args: unknown) => Promise<unknown>;
  close: () => void;
};

/**
 * Thrown by an AgentClient when a query fails in a way that may carry
 * sensitive detail (e.g. an HTTP response body). `message` is safe to
 * surface to the model/caller; `detail` is for server-side logs only.
 */
export class AgentError extends Error {
  detail: string;

  constructor(message: string, detail: string) {
    super(message);
    this.name = "AgentError";
    this.detail = detail;
  }
}

export function createAgentClient({
  agentUrl,
  agentCmd,
  agentTimeoutMs,
}: VoxConfig): AgentClient | null {
  if (agentUrl) return createHttpAgentClient(agentUrl, agentTimeoutMs);
  if (agentCmd) return createSubprocessAgentClient(agentCmd, agentTimeoutMs);
  return null;
}

export function createHttpAgentClient(url: URL, timeoutMs: number): AgentClient {
  const closedController = new AbortController();

  return {
    async query(args: unknown) {
      if (closedController.signal.aborted) {
        throw new Error("Agent client closed");
      }
      const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null;
      const signal = timeout
        ? AbortSignal.any([closedController.signal, timeout])
        : closedController.signal;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(args),
          signal,
        });
        const text = await res.text();
        if (!res.ok) {
          throw new AgentError("Agent request failed", `Agent HTTP ${res.status}: ${text}`);
        }
        const parsed = safeJsonParse<unknown>(text);
        return parsed.ok ? parsed.value : text;
      } catch (err) {
        if (timeout?.aborted && signal.reason === timeout.reason) {
          throw new Error(`Agent query timed out after ${timeoutMs}ms`);
        }
        throw err;
      }
    },
    close() {
      closedController.abort();
    },
  };
}

export function createSubprocessAgentClient(command: string, timeoutMs: number): AgentClient {
  const child = spawn(command, {
    shell: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
  });

  const rl = createInterface({ input: child.stdout });
  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer?: NodeJS.Timeout }
  >();

  rl.on("line", (line) => {
    const parsed = safeJsonParse<{ id?: string; result?: unknown; error?: unknown } | null>(line);
    if (!parsed.ok) return;
    if (!parsed.value || typeof parsed.value.id !== "string") return;
    const { id } = parsed.value;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    if (parsed.value.error) p.reject(parsed.value.error);
    else p.resolve(parsed.value.result ?? null);
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    rl.close();
    child.kill("SIGTERM");
    for (const [, p] of pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error("Agent process closed"));
    }
    pending.clear();
  };

  child.once("exit", close);
  child.on("error", close);
  child.stdin.on("error", close);

  return {
    async query(args: unknown) {
      const id = crypto.randomUUID();
      const payload = `${JSON.stringify({ id, type: "query", args })}\n`;
      if (closed || !child.stdin.writable) throw new Error("Agent stdin not writable");
      child.stdin.write(payload);
      return await new Promise((resolve, reject) => {
        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                pending.delete(id);
                reject(new Error(`Agent query timed out after ${timeoutMs}ms`));
              }, timeoutMs)
            : undefined;
        pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      });
    },
    close,
  };
}
