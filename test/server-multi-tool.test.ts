import assert from "node:assert/strict";
import test from "node:test";
import { createCallLogger } from "../src/logger.js";
import { handleTwilioSocket } from "../src/server.js";
import { config, fakeOpenAI, fakeSocket } from "../test-support/bridge.js";

test("a response with multiple tool calls sends exactly one response.create", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  await handleTwilioSocket({
    socket: sock.socket,
    config: config(),
    connect: oa.connect,
    createLogger: createCallLogger,
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  oa.emit({ type: "session.created" });
  oa.emit({ type: "session.updated" });

  oa.emit({
    type: "response.done",
    response: {
      output: [
        {
          type: "function_call",
          name: "save_call_report",
          call_id: "call_1",
          arguments: '{"report":{"reason":"first"}}',
        },
        {
          type: "function_call",
          name: "save_call_report",
          call_id: "call_2",
          arguments: '{"report":{"reason":"second"}}',
        },
      ],
    },
  });

  const responseCreates = oa.sent.filter((evt: any) => evt?.type === "response.create");
  assert.equal(
    responseCreates.length,
    1,
    `expected exactly 1 response.create but got ${responseCreates.length} — multiple tool calls must not each trigger a follow-up response`,
  );

  const itemCreates = oa.sent.filter((evt: any) => evt?.type === "conversation.item.create");
  assert.equal(itemCreates.length, 2, "expected one function_call_output per tool call");

  sock.emitClose();
});

test("a response with a single tool call still sends one response.create", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  await handleTwilioSocket({
    socket: sock.socket,
    config: config(),
    connect: oa.connect,
    createLogger: createCallLogger,
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  oa.emit({ type: "session.created" });
  oa.emit({ type: "session.updated" });

  oa.emit({
    type: "response.done",
    response: {
      output: [
        {
          type: "function_call",
          name: "save_call_report",
          call_id: "call_1",
          arguments: '{"report":{"reason":"only"}}',
        },
      ],
    },
  });

  const responseCreates = oa.sent.filter((evt: any) => evt?.type === "response.create");
  assert.equal(
    responseCreates.length,
    1,
    "a single tool call must produce exactly one response.create",
  );

  sock.emitClose();
});
