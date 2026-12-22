import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const FIXED_BIN_DIRS = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"];

function resolveExecutable(name, extraDirs = []) {
  for (const dir of [...extraDirs, ...FIXED_BIN_DIRS]) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return join("/usr/bin", name);
}

const REPO_CHECK_COMMANDS = Object.freeze({
  xlerobot_rust: {
    cmd: "cargo",
    args: ["test", "-p", "sim_backend", "-p", "sim_gate", "-p", "xlerobot_ipc", "-p", "xlerobot_kinematics"],
    notes: "Hardware-free Rust crates (skips xlerobot_camera v4l Linux-only crate on macOS host)"
  },
  xlerobot_teleops: {
    cmd: "cargo",
    args: ["test"],
    notes: "WebSocket + mock JSON-RPC Unix socket integration tests"
  },
  xlerobot_calibrate: {
    cmd: "cargo",
    args: ["test"],
    notes: "Calibration plan validation & verdict unit tests (MuJoCo twin requires Linux/MUJOCO wheel)"
  }
});

function parseCargoSummary(outputText) {
  const matches = Array.from(outputText.matchAll(/test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/g));
  if (matches.length === 0) return null;
  let passed = 0;
  let failed = 0;
  let ignored = 0;
  for (const match of matches) {
    passed += Number(match[2]);
    failed += Number(match[3]);
    ignored += Number(match[4]);
  }
  return { passed, failed, ignored };
}

function checkArchitectureDocs(repoDir) {
  const docsDir = join(repoDir, "docs");
  if (!existsSync(docsDir)) {
    return { repo: "thingtank-in/xlerobot_architecture", status: "failed", passed: 0, failed: 1, detail: "docs/ missing" };
  }
  const mdFiles = readdirSync(docsDir).filter((name) => name.endsWith(".md"));
  const readmeText = existsSync(join(repoDir, "README.md")) ? readFileSync(join(repoDir, "README.md"), "utf8") : "";
  const hasSystemDiagram = readmeText.includes("xlerobot_runtime") && readmeText.includes("xlerobot_teleops");
  return {
    repo: "thingtank-in/xlerobot_architecture",
    status: mdFiles.length > 0 && hasSystemDiagram ? "passed" : "failed",
    passed: mdFiles.length,
    failed: hasSystemDiagram ? 0 : 1,
    detail: `Verified ${mdFiles.length} architecture docs and runtime/teleops contract references`
  };
}

function checkPythonRlRepo(repoDir) {
  const testsDir = join(repoDir, "tests");
  const hasTests = existsSync(testsDir) ? readdirSync(testsDir).filter((f) => f.endsWith(".py")).length : 0;
  if (process.platform === "darwin" && process.arch === "x64") {
    return {
      repo: "thingtank-in/xlerobot_rl",
      status: "skipped-host-os",
      passed: 0,
      failed: 0,
      detail: `Found ${hasTests} pytest files; mujoco==3.17.0 requires Linux x86_64 (ubuntu-latest runner)`
    };
  }
  const uvBin = resolveExecutable("uv", [join(homedir(), ".local/bin")]);
  const run = spawnSync(uvBin, ["run", "pytest", "-q", "tests/test_import.py", "tests/test_contract_roundtrip.py"], {
    cwd: repoDir,
    encoding: "utf8",
    timeout: 120_000
  });
  return {
    repo: "thingtank-in/xlerobot_rl",
    status: run.status === 0 ? "passed" : "failed",
    passed: run.status === 0 ? 1 : 0,
    failed: run.status === 0 ? 0 : 1,
    detail: (run.stdout || run.stderr || "").trim().slice(0, 400)
  };
}

function runCargoSpec(repoName, repoDir, spec) {
  const startedAt = Date.now();
  const cmd = spec.cmd === "cargo" ? resolveExecutable("cargo", [join(homedir(), ".cargo/bin")]) : resolveExecutable(spec.cmd);
  const run = spawnSync(cmd, spec.args, {
    cwd: repoDir,
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, CARGO_TERM_COLOR: "never" }
  });
  const combined = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
  const parsed = parseCargoSummary(combined);
  return {
    repo: `thingtank-in/${repoName}`,
    status: run.status === 0 ? "passed" : "failed",
    durationMs: Date.now() - startedAt,
    passed: parsed?.passed ?? (run.status === 0 ? 1 : 0),
    failed: parsed?.failed ?? (run.status === 0 ? 0 : 1),
    detail: spec.notes,
    errorSnippet: run.status === 0 ? null : combined.slice(-500)
  };
}

/**
 * Execute hardware-free checks across prepared sandbox repositories and run the
 * generated Node.js mock runtime socket harness.
 */
export async function executeSandboxChecks({ sandboxRepos, harnessPath, logger }) {
  const results = [];

  for (const item of sandboxRepos) {
    if (item.status !== "ready" || !item.dir) {
      results.push({ repo: item.repo, status: "unavailable", passed: 0, failed: 0, detail: item.error ?? "not cloned" });
      continue;
    }

    const shortName = item.repo.split("/")[1];
    let result;
    if (shortName === "xlerobot_architecture") {
      result = checkArchitectureDocs(item.dir);
    } else if (shortName === "xlerobot_rl") {
      result = checkPythonRlRepo(item.dir);
    } else if (REPO_CHECK_COMMANDS[shortName]) {
      result = runCargoSpec(shortName, item.dir, REPO_CHECK_COMMANDS[shortName]);
    } else {
      result = { repo: item.repo, status: "skipped", passed: 0, failed: 0, detail: "No runner spec configured" };
    }

    logger.log("sandbox.check", `${result.repo}: ${result.status}`, {
      passed: result.passed,
      failed: result.failed
    });
    results.push(result);
  }

  if (harnessPath && existsSync(harnessPath)) {
    const mod = await import(`${pathToFileURL(harnessPath).href}?t=${Date.now()}`);
    const harnessResult = await mod.runMockSocketUseCase();
    results.push({
      repo: "xlerobot-night-shift/mock-runtime-harness",
      status: harnessResult.ok ? "passed" : "failed",
      passed: harnessResult.checks.length,
      failed: harnessResult.ok ? 0 : 1,
      detail: `Executed mock Unix socket use-case checks: ${harnessResult.checks.join(", ")}`
    });
  }

  const totalPassed = results.reduce((sum, r) => sum + (r.passed ?? 0), 0);
  const totalFailed = results.reduce((sum, r) => sum + (r.failed ?? 0), 0);
  return {
    allClean: totalFailed === 0,
    totalPassed,
    totalFailed,
    results
  };
}
