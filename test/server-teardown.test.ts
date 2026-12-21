import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { handleTwilioSocket } from "../src/server.js";
import { config, fakeOpenAI, fakeSocket, strictLogger } from "../test-support/bridge.js";

test("hang-up during an in-flight agent query does not crash the process", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  const logger = strictLogger();
  // A real subprocess agent that accepts the query but never answers, so the
  // query is still pending when the caller hangs up.
  const cfg = config({
    agentCmd: `${JSON.stringify(process.execPath)} -e "process.stdin.resume()"`,
  });
  await handleTwilioSocket({
    socket: sock.socket,
    config: cfg,
    connect: oa.connect,
    createLogger: logger.create,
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
          name: "query_agent",
          call_id: "call_1",
          arguments: '{"question":"what is the order status?"}',
        },
      ],
    },
  });
  await delay(100);

  // cleanupCall() closes the agent and the logger; the pending query then
  // rejects ("Agent process closed") and handleResponseDone's catch handler
  // logs tool.error. Regression: that write hit the ended log stream and
  // emitted an unlistened ERR_STREAM_WRITE_AFTER_END, killing the server.
  sock.emitClose();
  sock.emitMessage(JSON.stringify({ event: "stop", streamSid: "MZ1" }));
  sock.emitClose();
  await delay(150);

  assert.equal(oa.closeCount, 1);
  assert.equal(logger.state.closeCount, 1);
  assert.equal(logger.state.lateEventCount, 0, "teardown must suppress late logger callbacks");
  assert.ok(logger.state.events.some((event) => event.payload?.type === "twilio.ws.closed"));
  assert.equal(
    logger.state.events.some((event) => event.payload?.type === "tool.error"),
    false,
    "an expected teardown rejection must not be logged as a tool failure",
  );
  assert.equal(
    oa.sent.some(
      (event) => event?.type === "conversation.item.create" || event?.type === "response.create",
    ),
    false,
    "an in-flight tool must not resume the closed OpenAI session",
  );
});

test("Twilio stop followed by duplicate socket close tears down once", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  const logger = strictLogger();
  await handleTwilioSocket({
    socket: sock.socket,
    config: config(),
    connect: oa.connect,
    createLogger: logger.create,
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  sock.emitMessage(JSON.stringify({ event: "stop", streamSid: "MZ1" }));
  sock.emitClose();
  sock.emitClose();
  oa.emit({ type: "error", error: { message: "late" } });

  assert.equal(oa.closeCount, 1);
  assert.equal(logger.state.closeCount, 1);
  assert.equal(logger.state.lateEventCount, 0);
  assert.ok(logger.state.events.some((event) => event.payload?.type === "twilio.stop"));
  assert.equal(
    logger.state.events.some((event) => event.payload?.type === "twilio.ws.closed"),
    false,
  );
  assert.equal(
    logger.state.events.some((event) => event.payload?.type === "error"),
    false,
  );
});
