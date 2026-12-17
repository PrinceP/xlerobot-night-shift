import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const CADENCE_MS = Object.freeze({
  hourly: 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000
});

export function readSchedule(scheduleFile) {
  if (!existsSync(scheduleFile)) {
    return {
      scheduleId: "xlerobot-night-shift",
      taskId: "hw-free-ci",
      cadence: "daily",
      lastRunAt: new Date(Date.now() - CADENCE_MS.daily).toISOString()
    };
  }
  return JSON.parse(readFileSync(scheduleFile, "utf8"));
}

export function writeSchedule(scheduleFile, data) {
  const tempFile = `${scheduleFile}.tmp`;
  writeFileSync(tempFile, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tempFile, scheduleFile);
}

/**
 * Evaluate whether a nightly schedule tick is due at `nowIso`.
 * Produces a deterministic epochId tied to the scheduled slot so duplicate ticks
 * do not run the same night twice.
 */
export function evaluateSchedule(scheduleFile, nowIso = new Date().toISOString()) {
  const schedule = readSchedule(scheduleFile);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid timestamp: ${nowIso}`);
  }
  const intervalMs = schedule.intervalMs ?? CADENCE_MS[schedule.cadence] ?? CADENCE_MS.daily;
  const lastRunMs = Date.parse(schedule.lastRunAt);
  const nextDueMs = lastRunMs + intervalMs;

  if (nowMs < nextDueMs) {
    return { due: false, reason: "not_due", schedule, nextDueAt: new Date(nextDueMs).toISOString() };
  }

  const slotIso = new Date(nextDueMs).toISOString().replaceAll(/[:.]/g, "").slice(0, 15) + "Z";
  const epochId = `${schedule.taskId}-${slotIso}`;
  return {
    due: true,
    reason: "interval_elapsed",
    schedule,
    epochId,
    nextRunAt: new Date(nextDueMs).toISOString()
  };
}

export function markScheduleCompleted(scheduleFile, completedDueIso) {
  const current = readSchedule(scheduleFile);
  if (!current.lastRunAt || completedDueIso > current.lastRunAt) {
    writeSchedule(scheduleFile, { ...current, lastRunAt: completedDueIso });
  }
  return readSchedule(scheduleFile);
}
