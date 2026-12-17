import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function checkpointFilePath(stateDir) {
  return join(stateDir, "checkpoint.json");
}

export function checkpointHistoryPath(stateDir) {
  return join(stateDir, "checkpoints.jsonl");
}

/**
 * Read the most recent saved checkpoint from disk, or return null when none exists.
 */
export function readSavedCheckpoint(stateDir) {
  const filePath = checkpointFilePath(stateDir);
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

/**
 * Check whether an on-disk checkpoint represents an interrupted or failed run that can resume.
 */
export function hasResumableCheckpoint(stateDir) {
  const saved = readSavedCheckpoint(stateDir);
  if (!saved?.checkpoint) return false;
  return saved.checkpoint.phase !== "finished";
}

/**
 * Persist every workflow superstep checkpoint atomically (.tmp + renameSync) before
 * the next superstep starts, while streaming events to the timestamped run logger.
 */
export function createCheckpointEventHandler(stateDir, logger, extraListener = null) {
  mkdirSync(stateDir, { recursive: true });
  const targetFile = checkpointFilePath(stateDir);
  const historyFile = checkpointHistoryPath(stateDir);

  return (event) => {
    if (event.kind === "workflow.checkpointed") {
      const payload = {
        savedAt: new Date().toISOString(),
        workflowRunId: event.workflowRunId,
        checkpoint: event.checkpoint
      };
      const tempFile = `${targetFile}.tmp`;
      writeFileSync(tempFile, JSON.stringify(payload, null, 2), "utf8");
      renameSync(tempFile, targetFile);
      appendFileSync(
        historyFile,
        `${JSON.stringify({
          savedAt: payload.savedAt,
          workflowRunId: event.workflowRunId,
          phase: event.checkpoint.phase,
          superstep: event.checkpoint.superstep,
          completedNodeIds: event.checkpoint.completedNodeIds,
          nextNodeIds: event.checkpoint.nextNodeIds
        })}\n`,
        "utf8"
      );
      logger.log("workflow.checkpointed", `Saved ${event.checkpoint.phase} checkpoint`, {
        superstep: event.checkpoint.superstep,
        completedNodeIds: event.checkpoint.completedNodeIds,
        nextNodeIds: event.checkpoint.nextNodeIds
      });
    } else if (event.kind) {
      logger.log(event.kind, `Workflow event ${event.kind}`, {
        nodeId: event.nodeId ?? null,
        attempt: event.attempt ?? null
      });
    }

    if (typeof extraListener === "function") {
      extraListener(event);
    }
  };
}
