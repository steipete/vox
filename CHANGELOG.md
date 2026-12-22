# Changelog

## 0.2.6 - Unreleased

## 0.2.5 - 2026-12-22

**Highlights:** Vox rejects blank call targets before dialing and shows subcommand help even when an option is missing its value.

- Reject blank call targets, listener settings and simulator output paths before starting work. Keep subcommand help safe after an incomplete option.
- Fix clipped GitHub icons on the website and update Motion, Lucide, Vite React and the CLI development tools.

## 0.2.4 - 2026-12-21

**Highlights:** Cancelled simulator responses no longer query agents or write reports, and Vox now reports timeouts when an agent’s HTTP response stalls.

- Skip agent queries and report writes for cancelled simulator responses, matching live calls.
- Ignore null messages from Twilio and subprocess agents, and report agent timeouts even when the HTTP body stalls after headers.
- Correct the website quickstart so pnpm passes serve and simulate options to Vox.
- Refresh the Fastify bridge, WebSocket libraries, TypeScript, pnpm 10 and website build dependencies while preserving Node.js 22 support.

## 0.2.3 - 2026-11-15

**Highlights:** Simulations recover from failed agent queries and preserve buffered audio, while late Twilio call metadata is saved reliably.

- Keep simulation open after failed or timed-out agent queries, return a safe tool error, and save buffered audio. Thanks @SebTardif (#35).
- Persist late Twilio start IDs without changing the call start time; contain metadata write failures so logging cannot stop the bridge. Thanks @SebTardif (#36).
- Refresh compatible CLI and website dependencies while preserving Node.js 22 support and the esbuild security override.

- Refresh dotenv, formatter/linter tooling, website icons, and CSS/build dependencies while preserving quiet environment loading, environment precedence, and Node.js 22 support.

## 0.2.2 - 2026-10-23

**Highlights:** Simulator tool results produce one follow-up, and dependency updates patch Fastify, URI parsing, and Tinypool security advisories.

- Security: update both fast-uri dependency lines to reject encoded URI schemes and fix host canonicalization and relative-reference advisories.
- Simulation: submit all tool results before one follow-up response and keep terminal input blocked while tools are pending. Thanks @SebTardif (#31).

- Refresh compatible Fastify, CLI tooling, React, Vite, and website dependencies while retaining Node.js 22 support.
- Patch Fastify, both fast-uri dependency lines, and Tinypool security advisories; refresh compatible CLI and website dependencies and pnpm 10, with regression coverage for URI host normalization.
- Refresh Fastify, Node.js types, oxfmt/oxlint, Framer Motion, Lucide, React DOM types, and PostCSS to their latest compatible releases.
- Update Fastify, Node.js types, oxfmt/oxlint, and website dependencies, including Framer Motion 13; refresh both pnpm lockfiles while retaining the Node.js 22-compatible CLI and package manager.
- Refresh eligible JavaScript dependencies and upgrade the GitHub Actions Node setup to v7.

## 0.2.1 - 2026-08-10

**Highlight:** patched Fastify routing dependencies — three high-severity
advisories (`fast-uri` host confusion and `find-my-way`) are cleared from the
live request path.

- Refresh runtime and build dependencies: Fastify 5.11.3 with patched `fast-uri` 3.1.5/4.1.2 and `find-my-way` 9.7.0, clearing three high-severity advisories in URL parsing and routing; plus ws, React 19.2.8, Vite 8.2.1, Tailwind, and the oxc toolchain.
- Hold `commander` 15 and pnpm 11 (both require a newer Node floor than vox's Node ≥22 contract) and `framer-motion` 13 (animation major pending rendered-behavior validation).

## 0.2.0 - 2026-07-02

- Add and publish the Vox marketing website at https://voxcli.sh with responsive product guidance and automated GitHub Pages deployment. Thanks @joeVenner.
- Add an opt-in timeout for HTTP and subprocess agent queries, recover voice responses after failures, and keep HTTP error details out of model-visible output. Thanks @joeVenner.
- Add regression coverage for repeated barge-ins keeping audio truncation within item bounds. Thanks @joeVenner.
- End calls promptly when the OpenAI Realtime connection drops, clean up calls that end during provider connection setup, and surface terminal disconnects in `vox simulate`. Thanks @joeVenner.
- Make packed installs launch the `vox` CLI directly.
- Preserve path prefixes in `VOX_PUBLIC_BASE_URL` when building TwiML and WebSocket endpoints. Thanks @joeVenner.
- Send one Realtime follow-up after all tool outputs from a response, preventing multi-tool calls from colliding and silencing the assistant follow-up. Thanks @joeVenner.
- Prevent late call-log and tool callbacks after teardown from crashing the Vox server. Thanks @joeVenner.
- Skip tool execution, report writes, and follow-up responses for cancelled Realtime responses. Thanks @joeVenner.
- Refresh Node.js types, the native TypeScript preview, and the pnpm 10.x toolchain.

## 0.1.0 - 2026-06-11

### Added

- Twilio Media Streams to OpenAI Realtime bridge with inbound and outbound calling, local simulation, agent tools, and per-call logs.

### Fixed

- Track acknowledged Twilio playback marks and the media presentation clock for exact barge-in truncation, remove unheard queued responses, and avoid redundant Realtime cancellation errors. Thanks @devYRPauli.
- Stabilize voice-call setup and align simulation payloads with the current Realtime API. Thanks @tallmaro.

### Changed

- Require Node.js 22 or 24 and upgrade GitHub Actions with least-privilege permissions and concurrency cancellation. Thanks @joeVenner.
- Adopt pnpm, oxlint, oxfmt, and tsgo for development and CI.
