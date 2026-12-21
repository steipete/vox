import { createSessionConfig } from "../src/session.js";
import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../test-support/bridge.js";
import { createSimulateAudioResponse } from "../src/simulate.js";

test("simulate session update includes required realtime type", () => {
  const session = createSessionConfig(config(), "simulate");

  assert.equal(session.type, "realtime");
  assert.equal(session.audio.input.format.type, "audio/pcmu");
  assert.equal(session.audio.input.turn_detection.create_response, false);
  assert.equal(session.audio.output.format.type, "audio/pcmu");
  assert.equal(session.audio.output.voice, "marin");
});

test("simulate responses request audio only", () => {
  assert.deepEqual(createSimulateAudioResponse(), {
    output_modalities: ["audio"],
  });
  assert.deepEqual(createSimulateAudioResponse("Hello."), {
    instructions: "Hello.",
    output_modalities: ["audio"],
  });
});
