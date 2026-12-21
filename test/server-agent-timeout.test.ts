import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createCallLogger } from "../src/logger.js";
import { handleTwilioSocket } from "../src/server.js";
import { config, fakeOpenAI, fakeSocket } from "../test-support/bridge.js";

test("a stalled agent query produces an error function_call_output instead of hanging the call", async () => {
  const oa = fakeOpenAI();
  const sock = fakeSocket();
  const events: { source: string; payload: unknown }[] = [];
  // The agent process never replies; with a 50ms timeout the query must
  // reject and the model must still get a function_call_output.
  const cfg = config({ agentCmd: `node -e "process.stdin.resume()"`, agentTimeoutMs: 50 });
  await handleTwilioSocket({
    socket: sock.socket,
    config: cfg,
    connect: oa.connect,
    createLogger: (baseDir, id) => {
      const real = createCallLogger(baseDir, id);
      return {
        ...real,
        event: (source, payload) => {
          events.push({ source, payload });
          real.event(source, payload);
        },
      };
    },
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  oa.emit({ type: "session.created" });
  oa.emit({ type: "session.updated" });

  const followUp = oa.followUp();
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

  await followUp;

  const itemCreate = oa.sent.find((event: any) => event?.type === "conversation.item.create");
  assert.ok(itemCreate, "a function_call_output must be sent even when the agent times out");
  const output = JSON.parse(itemCreate.item.output);
  assert.equal(output.ok, false);
  assert.equal(output.error, "Agent request failed");
  const toolError = events.find(
    (event) => event.source === "vox" && (event.payload as any)?.type === "tool.error",
  );
  assert.match((toolError?.payload as any)?.error, /timed out after 50ms/);
  assert.ok(
    oa.sent.some((event: any) => event?.type === "response.create"),
    "the model must get a follow-up response so it can tell the caller something went wrong",
  );

  sock.emitClose();
});

test("an HTTP agent failure sends a generic error to the model but logs the response body", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("internal: db password is secret123");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected AddressInfo");

  const oa = fakeOpenAI();
  const sock = fakeSocket();
  const events: { source: string; payload: unknown }[] = [];
  const cfg = config({
    agentUrl: new URL(`http://127.0.0.1:${address.port}/query`),
    agentTimeoutMs: 1_000,
  });

  await handleTwilioSocket({
    socket: sock.socket,
    config: cfg,
    connect: oa.connect,
    createLogger: (baseDir, id) => {
      const real = createCallLogger(baseDir, id);
      return {
        ...real,
        event: (source, payload) => {
          events.push({ source, payload });
          real.event(source, payload);
        },
      };
    },
  });

  sock.emitMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }));
  oa.emit({ type: "session.created" });
  oa.emit({ type: "session.updated" });

  const followUp = oa.followUp();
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

  await followUp;

  const itemCreate = oa.sent.find((event: any) => event?.type === "conversation.item.create");
  assert.ok(itemCreate, "a function_call_output must be sent on agent HTTP failure");
  const output = JSON.parse(itemCreate.item.output);
  assert.equal(output.ok, false);
  assert.equal(
    output.error,
    "Agent request failed",
    "the model must not see the raw response body",
  );

  const toolError = events.find(
    (e) => e.source === "vox" && (e.payload as any)?.type === "tool.error",
  );
  assert.ok(toolError, "the detailed failure must be logged server-side");
  assert.match((toolError!.payload as any).error, /500/);
  assert.match((toolError!.payload as any).error, /secret123/);

  sock.emitClose();
  server.close();
});
