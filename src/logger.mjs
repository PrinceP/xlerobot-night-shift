import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Write timestamped JSONL and human-readable log entries for every workflow step.
 */
export function createRunLogger(runsDir, runId) {
  mkdirSync(runsDir, { recursive: true });
  const jsonlPath = join(runsDir, `${runId}.jsonl`);
  const textPath = join(runsDir, `${runId}.log`);

  function log(eventType, message, details = {}) {
    const timestamp = new Date().toISOString();
    const record = { timestamp, runId, eventType, message, ...details };
    appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, "utf8");
    const suffix = Object.keys(details).length > 0 ? ` ${JSON.stringify(details)}` : "";
    appendFileSync(textPath, `[${timestamp}] [${eventType}] ${message}${suffix}\n`, "utf8");
    return record;
  }

  return {
    runId,
    jsonlPath,
    textPath,
    log
  };
}
