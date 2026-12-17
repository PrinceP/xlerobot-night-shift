# Implementation Plan — `xlerobot-night-shift`

## Goal
Build a crash-safe, two-agent **Omega** team (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) that runs overnight to design, generate, and verify **hardware-free tests and GitHub Actions runner workflows** for the [`thingtank-in`](https://github.com/thingtank-in) XLeRobot robotics stack (`xlerobot_architecture`, `xlerobot_rust`, `xlerobot_teleops`, `xlerobot_calibrate`, `xlerobot_rl`).

## Architecture

1. **Two Collaborative Agents (`src/workflow.mjs`):**
   - **`usecase-architect`:** Reads hardware touchpoints (`serialport`, V4L2 cameras, Unix socket IPC, MuJoCo twin, ONNX contracts) across `thingtank-in` repositories plus past lessons from `@future-agi/omega-memory` (`Bm25MemoryBackend`), then plans hardware-free use cases and mock strategies.
   - **`runner-verifier`:** Evaluates generated test harnesses and GitHub Actions `ubuntu-latest` workflows, verifies zero physical hardware dependencies (`/dev/tty*`, `/dev/video*`), records lessons into memory, and produces a structured **Morning Report** (`reports/<epoch>-morning-report.md`).

2. **Crash-Safe Superstep Checkpointing (`src/checkpoint.mjs`, ref Cookbook 39):**
   - Uses `AgentWorkflowRunner` with a synchronous write-through `onEvent` handler on `workflow.checkpointed`.
   - Writes atomically (`state/checkpoint.json.tmp` → `renameSync` → `state/checkpoint.json`) before the next superstep starts, plus appends history to `state/checkpoints.jsonl`.
   - On restart (`--run` or `--resume`), detects an unfinished checkpoint and calls `runner.resume(...)` from `checkpoint.nextNodeIds` without re-running already-completed steps.

3. **Nightly Scheduling & Multi-Hour Shift Runner (`src/schedule.mjs`, `src/cli.mjs`, ref Cookbook 41):**
   - Tracks `lastRunAt` and `cadence` in `nightly.schedule.json` with idempotent epoch IDs so duplicate cron ticks never double-queue a run.
   - Supports `--shift` for continuous multi-hour / 6-hour autonomous execution with timestamped logs in `runs/`.

4. **Timestamped Step Logging (`src/logger.mjs`):**
   - Writes every superstep, retry, tool call, agent output, checkpoint, and schedule tick with ISO-8601 timestamps to both `runs/<runId>.jsonl` and `runs/<runId>.log`.

5. **SonarQube Clean Code Compliance (`sonar-project.properties`):**
   - Small single-purpose ES modules, explicit error handling, no hardcoded credentials, `.env.example` for configuration, and `node --test` unit/integration coverage in `test/`.
