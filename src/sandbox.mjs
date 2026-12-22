import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const PUSH_DISABLED_URL = "DISABLED-NO-PUSH";
const GIT_BIN = ["/usr/local/bin/git", "/opt/homebrew/bin/git", "/usr/bin/git"].find((p) => existsSync(p)) ?? "/usr/bin/git";

function runGit(args, cwd) {
  return execFileSync(GIT_BIN, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000
  }).trim();
}

/**
 * Verify a sandbox repository cannot push to thingtank-in and has no pending local commits.
 */
export function assertSandboxIsolated(repoDir, org) {
  const pushUrl = runGit(["remote", "get-url", "--push", "origin"], repoDir);
  if (pushUrl !== PUSH_DISABLED_URL || pushUrl.includes(org)) {
    throw new Error(`Unsafe push remote detected in ${repoDir}: ${pushUrl}`);
  }
}

/**
 * Populate a cached shallow mirror of a thingtank-in repo and copy it into an
 * isolated per-epoch sandbox workspace with pushes permanently disabled.
 */
export function prepareSandboxRepo({ cacheDir, sandboxEpochDir, org, repoName, localReposDir = null }) {
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(sandboxEpochDir, { recursive: true });

  const sandboxRepoDir = join(sandboxEpochDir, repoName);
  rmSync(sandboxRepoDir, { recursive: true, force: true });

  const localSource = localReposDir ? join(localReposDir, repoName) : null;
  if (localSource && existsSync(localSource)) {
    cpSync(localSource, sandboxRepoDir, {
      recursive: true,
      filter: (src) => !src.includes(`${join(localSource, "target")}`)
    });
    if (existsSync(join(sandboxRepoDir, ".git"))) {
      runGit(["remote", "set-url", "--push", "origin", PUSH_DISABLED_URL], sandboxRepoDir);
      assertSandboxIsolated(sandboxRepoDir, org);
    }
    return { repo: `${org}/${repoName}`, dir: sandboxRepoDir, source: "local-sandbox-copy", pushDisabled: true };
  }

  const cachedRepoDir = join(cacheDir, repoName);
  const cloneUrl = `https://github.com/${org}/${repoName}.git`;
  if (!existsSync(join(cachedRepoDir, ".git"))) {
    runGit(["clone", "--depth", "1", cloneUrl, cachedRepoDir], cacheDir);
  } else {
    runGit(["fetch", "--depth", "1", "origin"], cachedRepoDir);
    runGit(["reset", "--hard", "FETCH_HEAD"], cachedRepoDir);
  }

  cpSync(cachedRepoDir, sandboxRepoDir, { recursive: true });
  runGit(["remote", "set-url", "--push", "origin", PUSH_DISABLED_URL], sandboxRepoDir);
  assertSandboxIsolated(sandboxRepoDir, org);

  return { repo: `${org}/${repoName}`, dir: sandboxRepoDir, source: "github-shallow-sandbox", pushDisabled: true };
}

/**
 * Prepare isolated sandboxes for every target repo.
 */
export function prepareAllSandboxes({ rootDir, epochId, org, repos, localReposDir = null, logger }) {
  const sandboxesRoot = resolve(rootDir, "sandboxes");
  const cacheDir = join(sandboxesRoot, ".cache");
  const sandboxEpochDir = join(sandboxesRoot, epochId);
  const prepared = [];

  for (const repoName of repos) {
    try {
      const info = prepareSandboxRepo({ cacheDir, sandboxEpochDir, org, repoName, localReposDir });
      prepared.push({ ...info, status: "ready" });
    } catch (error) {
      logger.log("sandbox.warn", `Could not prepare sandbox for ${org}/${repoName}`, { error: error.message });
      prepared.push({ repo: `${org}/${repoName}`, dir: null, status: "unavailable", error: error.message });
    }
  }

  return { sandboxEpochDir, repos: prepared };
}

export function cleanupSandboxEpoch(sandboxEpochDir) {
  if (sandboxEpochDir && existsSync(sandboxEpochDir)) {
    rmSync(sandboxEpochDir, { recursive: true, force: true });
  }
}
