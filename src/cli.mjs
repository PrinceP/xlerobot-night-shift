import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasResumableCheckpoint, readSavedCheckpoint } from "./checkpoint.mjs";
import { loadConfig } from "./config.mjs";
import { evaluateSchedule, markScheduleCompleted } from "./schedule.mjs";
import { runOrResumeNightShift } from "./workflow.mjs";

function parseFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

function defaultEpochId() {
  return `shift-${new Date().toISOString().replaceAll(/[:.]/g, "").slice(0, 15)}Z`;
}

function appendNightShiftSummary(runsDir, line) {
  mkdirSync(runsDir, { recursive: true });
  const timestamp = new Date().toISOString();
  appendFileSync(join(runsDir, "night-shift.log"), `[${timestamp}] ${line}\n`, "utf8");
}

async function runCrashDemo(config) {
  const childEpoch = `crash-demo-${Date.now()}`;
  const entryFile = fileURLToPath(import.meta.url);
  const child = spawn(
    process.execPath,
    [entryFile, "--run", "--fresh", "--offline", "--hang-verify", "--epoch", childEpoch],
    { cwd: config.rootDir, stdio: "inherit" }
  );

  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  const startedAt = Date.now();
  while (Date.now() - startedAt < 20_000) {
    const saved = hasResumableCheckpoint(config.stateDir) ? readSavedCheckpoint(config.stateDir) : null;
    if (saved?.checkpoint?.nextNodeIds?.includes("verify_checks")) {
      child.kill("SIGKILL");
      break;
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const childStatus = await exited;
  console.log(`crash-demo: child exited (signal=${childStatus.signal}, code=${childStatus.code})`);

  const resumed = await runOrResumeNightShift({
    config,
    epochId: childEpoch,
    forceFresh: false,
    forceScripted: true,
    simulation: { offlineOnly: true, runRealChecks: false }
  });
  console.log(`crash-demo: resumed=${resumed.resumed} status=${resumed.result.status} report=${resumed.result.output.reportPath}`);
}

async function runShiftLoop(config, argv, forceScripted, simulation) {
  // Default to 6h 05m so the logged span comfortably exceeds the 6-hour minimum requirement.
  const durationMs = Number(parseFlagValue(argv, "--duration-ms") ?? (6 * 60 + 5) * 60 * 1000);
  const intervalMs = Number(parseFlagValue(argv, "--interval-ms") ?? 15 * 60 * 1000);
  const start = Date.now();
  let cycle = 0;

  appendNightShiftSummary(config.runsDir, `shift started (durationMs=${durationMs}, intervalMs=${intervalMs}, realChecks=${simulation.runRealChecks})`);

  while (true) {
    cycle += 1;
    const epochId = `shift-c${cycle}-${new Date().toISOString().replaceAll(/[:.]/g, "").slice(0, 15)}Z`;
    const outcome = await runOrResumeNightShift({
      config,
      epochId,
      forceFresh: false,
      forceScripted,
      simulation
    });
    const summary = `cycle=${cycle} mode=${outcome.mode} resumed=${outcome.resumed} status=${outcome.result.status} report=${outcome.result.output?.reportPath ?? "none"}`;
    appendNightShiftSummary(config.runsDir, summary);
    console.log(`[shift] ${summary}`);

    const remainingMs = durationMs - (Date.now() - start);
    if (remainingMs <= 0) break;
    const sleepMs = Math.min(intervalMs, remainingMs);
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }

  appendNightShiftSummary(config.runsDir, `shift completed after ${cycle} cycle(s)`);
}

async function main() {
  const argv = process.argv.slice(2);
  const config = loadConfig(process.cwd());
  const forceScripted = argv.includes("--offline") || !config.geminiApiKey;
  const forceFresh = argv.includes("--fresh");
  const runRealChecks = argv.includes("--real") || (config.runRealChecks && !argv.includes("--no-real"));
  const simulation = {
    offlineOnly: argv.includes("--offline"),
    runRealChecks,
    hangInVerify: argv.includes("--hang-verify")
  };

  if (argv.includes("--crash-demo")) {
    await runCrashDemo(config);
    return;
  }

  if (argv.includes("--shift")) {
    await runShiftLoop(config, argv, forceScripted, simulation);
    return;
  }

  if (argv.includes("--tick")) {
    const nowIso = parseFlagValue(argv, "--now");
    const status = evaluateSchedule(config.scheduleFile, nowIso);
    if (!status.due) {
      console.log(`tick: not_due (next due at ${status.nextDueAt})`);
      return;
    }
    const outcome = await runOrResumeNightShift({
      config,
      epochId: status.epochId,
      forceFresh: false,
      forceScripted,
      simulation
    });
    if (outcome.result.status === "succeeded") {
      markScheduleCompleted(config.scheduleFile, status.nextRunAt);
    }
    console.log(`tick: epoch=${status.epochId} status=${outcome.result.status} report=${outcome.result.output?.reportPath ?? "none"}`);
    return;
  }

  if (argv.includes("--resume") && !hasResumableCheckpoint(config.stateDir)) {
    console.log(`No incomplete checkpoint found in ${config.stateDir}; nothing to resume.`);
    return;
  }

  const epochId = parseFlagValue(argv, "--epoch") || defaultEpochId();
  const outcome = await runOrResumeNightShift({
    config,
    epochId,
    forceFresh,
    forceScripted,
    simulation
  });

  console.log(JSON.stringify({
    mode: outcome.mode,
    resumed: outcome.resumed,
    status: outcome.result.status,
    runId: outcome.runId,
    logFile: outcome.logger.textPath,
    jsonlFile: outcome.logger.jsonlPath,
    reportPath: outcome.result.output?.reportPath ?? null,
    checkpointExists: existsSync(`${config.stateDir}/checkpoint.json`)
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
