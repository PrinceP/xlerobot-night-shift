# XLeRobot Night Shift (`thingtank-in` Hardware-Free CI Crew)

Autonomous two-agent **Omega** team built with **Tirion** for the Sonar x Future AGI **Night Shift** hackathon.

It targets the [`thingtank-in`](https://github.com/thingtank-in) XLeRobot robotics repositories (`xlerobot_architecture`, `xlerobot_rust`, `xlerobot_teleops`, `xlerobot_calibrate`, `xlerobot_rl`) inside **isolated, read-only sandbox workspaces** (with `git push` disabled so nothing is ever committed or pushed to `thingtank-in`), running **real hardware-free tests** and generating `ubuntu-latest` GitHub Actions workflows for CI without physical SO-101 servos, USB cameras, or a Jetson Orin board.

## Two-Agent Architecture

1. **`usecase-architect` (`src/workflow.mjs`)**
   - Prepares isolated sandbox clones (`src/sandbox.mjs`) with `origin` push set to `DISABLED-NO-PUSH`.
   - Scans hardware touchpoints (`serialport` `/dev/tty*`, V4L2 `/dev/video*`, Unix socket JSON-RPC, MuJoCo twin, ONNX contracts) and recalls prior lessons from `@future-agi/omega-memory` (`Bm25MemoryBackend`).
   - Designs hardware-free use cases, `ubuntu-latest` GitHub Actions YAML, and a live Unix-socket JSON-RPC mock harness (`artifacts/<epochId>/`).
2. **`runner-verifier` (`src/workflow.mjs`, `src/runner.mjs`)**
   - Executes real hardware-free test suites inside the sandboxes (`xlerobot_rust` `sim_backend`/`sim_gate`/`xlerobot_ipc`/`xlerobot_kinematics`, `xlerobot_teleops` WebSocket+IPC tests, `xlerobot_calibrate` plan tests, `xlerobot_architecture` doc checks) plus the Node.js mock Unix-socket harness (`jsonrpc-clamp`, `estop-guard`).
   - Optionally runs headless Tirion (`tirion --prompt` via `src/tirion-worker.mjs`) on generated artifacts.
   - Persists operational lessons to `state/memory.json` and writes an honest **Morning Report** to `reports/<epochId>-morning-report.md`.

### Durability & Logging
- **Write-through superstep checkpointing** (`src/checkpoint.mjs`, patterned after `future-agi/omega` Cookbook 39): saves atomic checkpoints (`state/checkpoint.json.tmp` → `state/checkpoint.json`) after every superstep so a restarted process resumes from `nextNodeIds` without repeating finished steps.
- **Idempotent nightly scheduling** (`src/schedule.mjs`, patterned after `future-agi/omega` Cookbook 41): tracks `lastRunAt` in `nightly.schedule.json`.
- **Timestamped step logs** (`src/logger.mjs`): logs every step, retry, tool call, and checkpoint to `runs/<runId>.jsonl`, `runs/<runId>.log`, and `runs/night-shift.log`.

## Prerequisites

- **Node.js `>= 22.18.0`**
- **Rust / Cargo** (for real sandboxed `cargo test` runs on `xlerobot_rust`, `xlerobot_teleops`, `xlerobot_calibrate`)
- **Omega packages:** `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`

## Setup

```sh
git clone https://github.com/PrinceP/xlerobot-night-shift.git
cd xlerobot-night-shift
npm install
cp .env.example .env
# Optional: set GEMINI_API_KEY in .env (runs cleanly with scripted fallback if omitted)
```

## Running

```sh
# Run the test suite (offline deterministic, tests crash/resume, memory, sandbox isolation, scheduling)
npm test

# Run a single real sandboxed check against thingtank-in (never commits/pushes to thingtank-in)
npm run real-check

# Demonstrate SIGKILL crash + automatic checkpoint resume (pull-the-plug test)
npm run crash-demo

# Run one nightly schedule tick
npm run tick

# Run the 6-hour autonomous Night Shift loop (keep Mac awake with caffeinate -ims)
caffeinate -ims npm run night-shift
```

## SonarQube Cloud Quality Gate

Configured via `sonar-project.properties` for **SonarQube Cloud**:
[PrinceP/xlerobot-night-shift on SonarQube Cloud](https://sonarqube.us/dashboard?id=PrinceP_xlerobot-night-shift&branch=main) (`PrinceP_xlerobot-night-shift`, automatic analysis on `main` and pull requests — Quality Gate passing, `0` open issues).

## Run Evidence & Morning Report

- **6-Hour Unattended Run Log:** [`runs/night-shift.log`](runs/night-shift.log) (`2026-12-22T04:24:36Z` → `2026-12-22T10:31:23Z`, **6h 06m 47s**, **23/23 cycles succeeded**, Cycle 1 resumed from checkpoint after restart)
- **Resumed Cycle 1 Trace:** [`runs/run-shift-c1-2026-12-22T0424Z-1797913476047.log`](runs/run-shift-c1-2026-12-22T0424Z-1797913476047.log)
- **Sample Morning Report (Cycle 23):** [`reports/shift-c23-2026-12-22T1029Z-morning-report.md`](reports/shift-c23-2026-12-22T1029Z-morning-report.md)

## AI Tools Used

- **Tirion** (`v0.4.0.980+ed94bc524628`, running in Ubuntu x86_64 Docker on Intel macOS) — primary coding CLI and optional headless review worker (`src/tirion-worker.mjs`).
- **Google Antigravity / Gemini** — assisted with workflow debugging, SonarQube Cloud issue remediation, and rendering demo screenshots/clips from real logs.
