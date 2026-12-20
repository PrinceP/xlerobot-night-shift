import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { hasResumableCheckpoint, readSavedCheckpoint } from "../src/checkpoint.mjs";
import { loadConfig } from "../src/config.mjs";
import { PersistentNightShiftMemory } from "../src/memory.mjs";
import { assertSandboxIsolated, prepareSandboxRepo } from "../src/sandbox.mjs";
import { evaluateSchedule, markScheduleCompleted, writeSchedule } from "../src/schedule.mjs";
import { runOrResumeNightShift } from "../src/workflow.mjs";

const CLI_PATH = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const tempDirs = [];

function makeTempWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "xlerobot-night-shift-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("xlerobot-night-shift workflow", () => {
  it("runs both agents end-to-end and logs timestamped steps to runs/", async () => {
    const dir = makeTempWorkspace();
    const config = loadConfig(dir, { THINGTANK_ORG: "thingtank-in" });

    const outcome = await runOrResumeNightShift({
      config,
      epochId: "test-epoch-1",
      forceFresh: true,
      forceScripted: true,
      simulation: { offlineOnly: true }
    });

    assert.equal(outcome.resumed, false);
    assert.equal(outcome.result.status, "succeeded");
    assert.equal(hasResumableCheckpoint(config.stateDir), false);

    const reportPath = outcome.result.output.reportPath;
    assert.equal(existsSync(reportPath), true);
    const reportText = readFileSync(reportPath, "utf8");
    assert.match(reportText, /Night Shift Morning Report/);
    assert.match(reportText, /5\/5/);

    const logFiles = readdirSync(config.runsDir);
    assert.ok(logFiles.some((f) => f.endsWith(".jsonl")));
    assert.ok(logFiles.some((f) => f.endsWith(".log")));

    const jsonlLines = readFileSync(outcome.logger.jsonlPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(jsonlLines.every((entry) => /^\d{4}-\d{2}-\d{2}T/.test(entry.timestamp)));
    assert.ok(jsonlLines.some((entry) => entry.eventType === "workflow.checkpointed"));

    const generatedWorkflow = readFileSync(join(config.artifactsDir, "test-epoch-1", "hardware-free-usecases.yml"), "utf8");
    assert.match(generatedWorkflow, /runs-on: ubuntu-latest/);
    assert.match(generatedWorkflow, /XLEROBOT_SIM_BACKEND/);
  });

  it("resumes from disk checkpoint after SIGKILL without repeating completed steps", async () => {
    const dir = makeTempWorkspace();
    const child = spawn(
      process.execPath,
      [CLI_PATH, "--run", "--fresh", "--offline", "--hang-verify", "--epoch", "sigkill-epoch"],
      { cwd: dir, stdio: "ignore" }
    );

    const exited = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    const stateDir = join(dir, "state");
    const startedAt = Date.now();
    while (Date.now() - startedAt < 20_000) {
      if (hasResumableCheckpoint(stateDir)) {
        const saved = readSavedCheckpoint(stateDir);
        if (saved.checkpoint.nextNodeIds.includes("verify_checks")) {
          child.kill("SIGKILL");
          break;
        }
      }
      if (child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    const exitStatus = await exited;
    assert.equal(exitStatus.signal, "SIGKILL");
    assert.equal(hasResumableCheckpoint(stateDir), true);

    const savedBeforeResume = readSavedCheckpoint(stateDir);
    assert.ok(savedBeforeResume.checkpoint.completedNodeIds.includes("architect_plan"));
    assert.ok(savedBeforeResume.checkpoint.completedNodeIds.includes("generate_artifacts"));

    const config = loadConfig(dir, {});
    const resumedOutcome = await runOrResumeNightShift({
      config,
      epochId: "sigkill-epoch",
      forceFresh: false,
      forceScripted: true,
      simulation: { offlineOnly: true }
    });

    assert.equal(resumedOutcome.resumed, true);
    assert.equal(resumedOutcome.result.status, "succeeded");

    const stepsAfterCheckpoint = resumedOutcome.result.steps
      .filter((step) => step.superstep > savedBeforeResume.checkpoint.superstep)
      .map((step) => step.nodeId);

    assert.equal(stepsAfterCheckpoint.includes("inspect_repos"), false);
    assert.equal(stepsAfterCheckpoint.includes("architect_plan"), false);
    assert.equal(stepsAfterCheckpoint.includes("generate_artifacts"), false);
    assert.equal(stepsAfterCheckpoint.includes("verify_checks"), true);
    assert.equal(stepsAfterCheckpoint.includes("verifier_report"), true);
  });

  it("persists operational memory via @future-agi/omega-memory across restarts", async () => {
    const dir = makeTempWorkspace();
    const stateDir = join(dir, "state");

    const first = new PersistentNightShiftMemory(stateDir);
    await first.remember({
      id: "mem-1",
      content: "Mock xlerobot_rust Unix socket JSON-RPC instead of opening /dev/ttyUSB0 on ubuntu-latest",
      tags: ["xlerobot_rust", "github-runners"]
    });

    const restarted = new PersistentNightShiftMemory(stateDir);
    await restarted.ready();
    assert.equal(restarted.count(), 1);
    const hits = await restarted.recall("xlerobot_rust github runner socket", 3);
    assert.equal(hits.length, 1);
    assert.match(hits[0].content, /Unix socket/);
  });

  it("schedules nightly runs idempotently and advances lastRunAt on success", () => {
    const dir = makeTempWorkspace();
    const scheduleFile = join(dir, "nightly.schedule.json");
    writeSchedule(scheduleFile, {
      scheduleId: "xlerobot-night-shift",
      taskId: "hw-free-ci",
      cadence: "daily",
      lastRunAt: "2026-12-16T02:00:00.000Z"
    });

    const early = evaluateSchedule(scheduleFile, "2026-12-17T01:45:00.000Z");
    assert.equal(early.due, false);

    const due = evaluateSchedule(scheduleFile, "2026-12-17T02:05:00.000Z");
    assert.equal(due.due, true);
    assert.equal(due.epochId, "hw-free-ci-2026-12-17T0200Z");

    markScheduleCompleted(scheduleFile, due.nextRunAt);
    const repeated = evaluateSchedule(scheduleFile, "2026-12-17T02:15:00.000Z");
    assert.equal(repeated.due, false);
    writeFileSync(join(dir, "verified.txt"), "ok", "utf8");
  });

  it("isolates sandboxed repos with push disabled so thingtank-in is never modified", () => {
    const dir = makeTempWorkspace();
    const sourceRoot = join(dir, "upstream");
    const repoSource = join(sourceRoot, "xlerobot_rust");
    mkdirSync(repoSource, { recursive: true });
    execFileSync("git", ["init"], { cwd: repoSource });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/thingtank-in/xlerobot_rust.git"], { cwd: repoSource });

    const sandbox = prepareSandboxRepo({
      cacheDir: join(dir, "cache"),
      sandboxEpochDir: join(dir, "sandboxes", "epoch-1"),
      org: "thingtank-in",
      repoName: "xlerobot_rust",
      localReposDir: sourceRoot
    });

    assert.equal(sandbox.pushDisabled, true);
    assertSandboxIsolated(sandbox.dir, "thingtank-in");
    const upstreamPush = execFileSync("git", ["remote", "get-url", "--push", "origin"], { cwd: repoSource, encoding: "utf8" }).trim();
    assert.match(upstreamPush, /thingtank-in/);
  });
});
