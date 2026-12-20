import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Optionally invoke Tirion in headless `--prompt` mode to review generated
 * artifacts inside our own repo (never inside thingtank-in sandboxes).
 */
export function reviewWithTirion({ tirionCmd, workDir, prompt, enabled = false, logger }) {
  if (!enabled) {
    return { invoked: false, status: "disabled", detail: "Set USE_TIRION_WORKER=1 to run headless Tirion review" };
  }
  if (!tirionCmd || (tirionCmd.startsWith("/") && !existsSync(tirionCmd))) {
    return { invoked: false, status: "unavailable", detail: `Tirion command not found: ${tirionCmd}` };
  }

  const run = spawnSync(tirionCmd, ["--prompt", prompt], {
    cwd: workDir,
    encoding: "utf8",
    timeout: 90_000
  });

  const combined = `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim();
  const status = run.status === 0 ? "passed" : "failed";
  logger.log("tirion.worker", `Headless Tirion review ${status}`, { exitCode: run.status });
  return {
    invoked: true,
    status,
    output: combined.slice(0, 1200)
  };
}
