# XLeRobot Night Shift (`thingtank-in` Hardware-Free CI Crew)

Autonomous two-agent **Omega** team built with **Tirion** for the Sonar x Future AGI **Night Shift** hackathon.

It targets the [`thingtank-in`](https://github.com/thingtank-in) XLeRobot robotics repositories (`xlerobot_architecture`, `xlerobot_rust`, `xlerobot_teleops`, `xlerobot_calibrate`, `xlerobot_rl`) and designs, generates, and verifies **hardware-free integration tests and `ubuntu-latest` GitHub Actions workflows** so robotics use cases can be validated in CI without physical SO-101 servos, USB cameras, or a Jetson Orin board.

## Two-Agent Architecture

1. **`usecase-architect` (`src/workflow.mjs`)**
   - Inspects target `thingtank-in` repositories (local checkouts or GitHub metadata) and recalls prior lessons from `@future-agi/omega-memory` (`Bm25MemoryBackend`).
   - Maps hardware boundaries (`serialport` `/dev/tty*`, V4L2 `/dev/video*`, Unix socket JSON-RPC, MuJoCo twin, ONNX contracts) into hardware-free test scenarios.
2. **`runner-verifier` (`src/workflow.mjs`)**
   - Validates generated `ubuntu-latest` GitHub Actions YAML and mock socket harnesses (`artifacts/<epochId>/`), confirming zero physical device dependencies.
   - Persists new operational lessons to `state/memory.json` and writes a structured **Morning Report** to `reports/<epochId>-morning-report.md`.

### Durability & Logging
- **Write-through superstep checkpointing** (`src/checkpoint.mjs`, patterned after `future-agi/omega` Cookbook 39): saves atomic checkpoints (`state/checkpoint.json.tmp` → `state/checkpoint.json`) after every superstep so a restarted process resumes from `nextNodeIds` without repeating finished steps.
- **Idempotent nightly scheduling** (`src/schedule.mjs`, patterned after `future-agi/omega` Cookbook 41): tracks `lastRunAt` in `nightly.schedule.json`.
- **Timestamped step logs** (`src/logger.mjs`): logs every step, retry, tool call, and checkpoint to `runs/<runId>.jsonl` and `runs/<runId>.log`.

## Prerequisites

- **Node.js `>= 22.18.0`**
- **Omega packages:** `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`

## Setup

```sh
git clone https://github.com/PrinceP/xlerobot-night-shift.git
cd xlerobot-night-shift
npm install
cp .env.example .env
# Add your GEMINI_API_KEY in .env (optional: omit for deterministic offline mode)
```

## Running

```sh
# Run the test suite (offline deterministic, tests crash/resume, memory, scheduling)
npm test

# Run once (live Gemini if GEMINI_API_KEY is set, or pass --offline)
npm start
node src/cli.mjs --run --offline

# Demonstrate SIGKILL crash + automatic checkpoint resume
npm run crash-demo

# Run one nightly schedule tick
npm run tick

# Run a 6-hour autonomous Night Shift loop (15-minute intervals by default)
npm run night-shift
```

## SonarQube Cloud Quality Gate

Configured via `sonar-project.properties` for **SonarQube Cloud** (`PrinceP_xlerobot-night-shift`). Import `PrinceP/xlerobot-night-shift` in [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/signup-free) (free for public GitHub repositories) so SonarQube Cloud automatically checks `main` and pull requests and keeps the Quality Gate passing.
