import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createCallLogger } from "../src/logger.js";
import { handleTwilioSocket } from "../src/server.js";
import { config, fakeOpenAI, fakeSocket } from "../test-support/bridge.js";

test("a cancelled response does not execute its function calls", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  const cfg = config();
  let logDir = "";
  await handleTwilioSocket({
    socket: sock.socket,
    config: cfg,
    connect: oa.connect,
    createLogger: (baseDir, id) => {
      const logger = createCallLogger(baseDir, id);
      logDir = logger.dir;
      return logger;
    },
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  oa.emit({ type: "session.created" });
  oa.emit({ type: "session.updated" });

  oa.emit({
    type: "response.done",
    response: {
      status: "cancelled",
      output: [
        {
          type: "function_call",
          name: "query_agent",
          call_id: "call_1",
          arguments: '{"question":"what is the order status?"}',
        },
        {
          type: "function_call",
          name: "save_call_report",
          call_id: "call_2",
          arguments: "{}",
        },
      ],
    },
  });
  await delay(50);

  assert.equal(
    oa.sent.some((event: any) => event?.type === "conversation.item.create"),
    false,
    "a cancelled response must not produce function_call_output items",
  );
  assert.equal(
    oa.sent.some((event: any) => event?.type === "response.create"),
    false,
    "a cancelled response must not trigger a follow-up response",
  );
  assert.equal(
    fs.existsSync(path.join(logDir, "report.json")),
    false,
    "a cancelled save_call_report must not write a report",
  );
});
