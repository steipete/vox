#!/usr/bin/env node

import { Command, InvalidArgumentError } from "commander";
import "dotenv/config";
import { loadConfig } from "./config.js";
import { startServer } from "./server.js";
import { runSimulate } from "./simulate.js";
import { dialTwilioCall } from "./twilio.js";

function requiredValue(value: string) {
  if (!value.trim() || value.startsWith("--") || value === "-h") {
    throw new InvalidArgumentError("Expected a non-blank value.");
  }
  return value;
}

const program = new Command();

program.name("vox").description("Phone calling bridge: Twilio ↔ OpenAI Realtime").version("0.2.4");

program
  .command("serve")
  .description("Start the Vox bridge server")
  .option("--host <host>", "Host to bind", requiredValue, "127.0.0.1")
  .option("--port <port>", "Port to bind", requiredValue, "3000")
  .action(async (opts) => {
    const config = loadConfig();
    const port = Number(opts.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      throw new Error(`Invalid --port: ${opts.port}`);
    await startServer({
      host: String(opts.host),
      port,
      config,
    });
  });

program
  .command("dial")
  .description("Place an outbound call via Twilio and connect to Vox /twiml")
  .argument("<to>", "Destination phone number in E.164, e.g. +14155550123", requiredValue)
  .requiredOption("--from <from>", "Caller ID / Twilio number in E.164", requiredValue)
  .option(
    "--twiml-url <url>",
    "Override TwiML URL (defaults to VOX_PUBLIC_BASE_URL + /twiml)",
    requiredValue,
  )
  .action(async (to, opts) => {
    const config = loadConfig();
    const twimlUrl =
      opts.twimlUrl !== undefined
        ? opts.twimlUrl
        : config.publicBaseUrl
          ? (() => {
              const u = new URL(config.publicBaseUrl.toString());
              u.pathname = u.pathname.replace(/\/$/, "") + "/twiml";
              return u.toString();
            })()
          : null;

    if (!twimlUrl) {
      throw new Error(
        "Missing TwiML URL. Set VOX_PUBLIC_BASE_URL (public https base URL for your running `vox serve`) or pass --twiml-url.",
      );
    }

    const result = await dialTwilioCall({
      to,
      from: String(opts.from),
      url: twimlUrl,
      twilioAccountSid: config.twilioAccountSid,
      twilioAuthToken: config.twilioAuthToken,
    });

    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("simulate")
  .description("Run a local (no-Twilio) simulation via stdin/stdout")
  .option("--no-play", "Do not play assistant audio")
  .option("--out <dir>", "Directory to write wav files", requiredValue)
  .action(async (opts) => {
    const config = loadConfig();
    const outDir = opts.out ?? config.logDir;
    await runSimulate({
      config,
      outDir,
      playAudio: Boolean(opts.play),
    });
  });

// Commander can otherwise consume a help flag as a required option value.
const args = process.argv.slice(2);
const end = args.indexOf("--");
if (args.slice(0, end < 0 ? args.length : end).some((arg) => arg === "--help" || arg === "-h")) {
  program.commands.find((command) => command.name() === args[0])?.help();
}

program.parseAsync(process.argv).catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`vox: ${msg}\n`);
  process.exitCode = 1;
});
