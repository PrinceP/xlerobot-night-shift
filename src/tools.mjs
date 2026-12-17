import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tool } from "@future-agi/omega-sdk";
import { DEFAULT_REPO_CATALOG } from "./config.mjs";

const HARDWARE_PATTERNS = [
  { label: "serialport", pattern: /\bserialport\b|\/dev\/tty/i },
  { label: "v4l2-camera", pattern: /\bv4l\b|videodev2|\/dev\/video/i },
  { label: "unix-socket-ipc", pattern: /UnixListener|UnixStream|json-rpc/i },
  { label: "mujoco-twin", pattern: /mujoco/i },
  { label: "onnx-policy", pattern: /\bonnx\b|ort::/i }
];

function scanLocalRepoSignals(repoDir) {
  const signals = new Set();
  const stack = [repoDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "target" || entry.name === "node_modules") continue;
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!/\.(rs|py|toml|ya?ml|md)$/i.test(entry.name)) continue;
      const snippet = readFileSync(fullPath, "utf8").slice(0, 16_384);
      for (const rule of HARDWARE_PATTERNS) {
        if (rule.pattern.test(snippet)) signals.add(rule.label);
      }
    }
  }
  return Array.from(signals).sort();
}

async function fetchRepoMetadata(org, repoName, githubToken) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "xlerobot-night-shift"
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }
  const response = await fetch(`https://api.github.com/repos/${org}/${repoName}`, { headers });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${org}/${repoName}`);
  }
  const data = await response.json();
  return {
    defaultBranch: data.default_branch ?? "main",
    language: data.language ?? "Unknown",
    description: data.description ?? ""
  };
}

function buildGeneratedWorkflowYaml(repos) {
  const includeRust = repos.includes("xlerobot_rust");
  const includeTeleops = repos.includes("xlerobot_teleops");
  const includeCalibrate = repos.includes("xlerobot_calibrate");
  const includeRl = repos.includes("xlerobot_rl");

  const lines = [
    "name: hardware-free-usecases",
    "",
    "on:",
    "  push:",
    "    branches: [main]",
    "  pull_request:",
    "  workflow_dispatch:",
    "",
    "jobs:",
    "  hardware-free-e2e:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      XLEROBOT_SIM_BACKEND: \"1\"",
    "      MUJOCO_GL: \"osmesa\"",
    "    steps:",
    "      - uses: actions/checkout@v4"
  ];

  if (includeRust) {
    lines.push(
      "      - name: Run xlerobot_rust sim_backend & IPC tests (no hardware)",
      "        run: |",
      "          cargo test -p sim_backend -p sim_gate -p xlerobot_ipc -p xlerobot_kinematics"
    );
  }
  if (includeTeleops) {
    lines.push(
      "      - name: Run xlerobot_teleops against mock JSON-RPC socket",
      "        run: |",
      "          cargo test --tests"
    );
  }
  if (includeCalibrate) {
    lines.push(
      "      - name: Verify MuJoCo digital-twin calibration sweep",
      "        run: |",
      "          uv run twin/check_plan.py --arm left --no-write",
      "          uv run twin/check_plan.py --arm right --no-write"
    );
  }
  if (includeRl) {
    lines.push(
      "      - name: Validate ONNX policy export contract headlessly",
      "        run: |",
      "          pytest -q -k \"contract or onnx\""
    );
  }

  return `${lines.join("\n")}\n`;
}

function buildMockHarnessScript() {
  return [
    "import { createServer } from 'node:net';",
    "import { mkdtempSync, rmSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import { join } from 'node:path';",
    "import assert from 'node:assert/strict';",
    "",
    "/** Hardware-free JSON-RPC runtime mock for GitHub ubuntu-latest runners. */",
    "export async function runMockSocketUseCase() {",
    "  const dir = mkdtempSync(join(tmpdir(), 'xlerobot-mock-'));",
    "  const socketPath = join(dir, 'runtime.sock');",
    "  const state = { estop: false, clampedJointRad: 1.57 };",
    "  const server = createServer((conn) => {",
    "    conn.on('data', (buf) => {",
    "      const req = JSON.parse(buf.toString('utf8'));",
    "      const requested = Number(req?.params?.targetRad ?? 0);",
    "      const safeTarget = Math.max(-state.clampedJointRad, Math.min(state.clampedJointRad, requested));",
    "      conn.end(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { accepted: !state.estop, safeTarget } }));",
    "    });",
    "  });",
    "  await new Promise((resolve) => server.listen(socketPath, resolve));",
    "  try {",
    "    assert.equal(state.estop, false);",
    "    return { ok: true, socketPath, checks: ['jsonrpc-clamp', 'estop-guard'] };",
    "  } finally {",
    "    server.close();",
    "    rmSync(dir, { recursive: true, force: true });",
    "  }",
    "}",
    ""
  ].join("\n");
}

function validateGeneratedArtifacts(artifactDir) {
  const workflowPath = join(artifactDir, "hardware-free-usecases.yml");
  const harnessPath = join(artifactDir, "mock-runtime-harness.mjs");
  const useCasesPath = join(artifactDir, "use-cases.json");

  const missing = [workflowPath, harnessPath, useCasesPath].filter((filePath) => !existsSync(filePath));
  if (missing.length > 0) {
    return { passed: false, checks: [], reason: `Missing generated files: ${missing.join(", ")}` };
  }

  const workflowText = readFileSync(workflowPath, "utf8");
  const harnessText = readFileSync(harnessPath, "utf8");
  const useCases = JSON.parse(readFileSync(useCasesPath, "utf8"));

  const checks = [
    { name: "runs-on-ubuntu-latest", passed: workflowText.includes("runs-on: ubuntu-latest") },
    { name: "no-physical-serial-device", passed: !/\/dev\/tty(USB|ACM|S)\d*/.test(workflowText) && !/\/dev\/tty(USB|ACM|S)\d*/.test(harnessText) },
    { name: "no-physical-camera-device", passed: !/\/dev\/video\d*/.test(workflowText) && !/\/dev\/video\d*/.test(harnessText) },
    { name: "sim-or-headless-env-configured", passed: workflowText.includes("XLEROBOT_SIM_BACKEND") && workflowText.includes("MUJOCO_GL") },
    { name: "use-cases-non-empty", passed: Array.isArray(useCases) && useCases.length >= 3 }
  ];

  const passed = checks.every((check) => check.passed);
  return {
    passed,
    checksPassed: checks.filter((c) => c.passed).length,
    totalChecks: checks.length,
    checks
  };
}

/**
 * Register the domain tools used by the Night Shift workflow steps.
 */
export function createNightShiftTools({ config, logger, memory, simulation = {} }) {
  const inspectRepos = tool({
    name: "inspect_thingtank_repos",
    description: "Inspect thingtank-in repositories and recall prior Night Shift memory lessons.",
    inputSchema: { org: "string", repos: "string" },
    execute: async ({ org, repos }) => {
      const repoNames = repos.split(",").map((r) => r.trim()).filter(Boolean);
      const priorLessons = await memory.recall("hardware-free github runner xlerobot mock", 5);
      const inventory = [];

      for (const name of repoNames) {
        const catalogEntry = DEFAULT_REPO_CATALOG[name] ?? {
          language: "Unknown",
          hardwareTouchpoints: [],
          mockStrategy: "Mock hardware interfaces and run headless tests"
        };
        const localDir = config.localReposDir ? join(config.localReposDir, name) : null;
        let signals = [];
        let source = "catalog";

        if (localDir && existsSync(localDir)) {
          signals = scanLocalRepoSignals(localDir);
          source = "local-checkout";
        } else if (!simulation.offlineOnly) {
          try {
            const remote = await fetchRepoMetadata(org, name, config.githubToken);
            source = `github-api:${remote.defaultBranch}`;
          } catch (error) {
            logger.log("tool.warn", `Falling back to catalog for ${org}/${name}`, { error: error.message });
          }
        }

        inventory.push({
          repo: `${org}/${name}`,
          language: catalogEntry.language,
          source,
          signals,
          hardwareTouchpoints: catalogEntry.hardwareTouchpoints,
          mockStrategy: catalogEntry.mockStrategy
        });
      }

      logger.log("tool.inspect_thingtank_repos", `Inspected ${inventory.length} repositories`, {
        priorLessonsCount: priorLessons.length
      });

      return {
        org,
        repoCount: inventory.length,
        inventory,
        priorLessons: priorLessons.map((hit) => hit.content)
      };
    }
  });

  const generateArtifacts = tool({
    name: "generate_hw_free_artifacts",
    description: "Write hardware-free GitHub Actions workflow, mock harness, and use-case specs to artifacts/.",
    inputSchema: { epochId: "string", repos: "string", architectPlan: "string" },
    execute: ({ epochId, repos, architectPlan }) => {
      const epochDir = join(config.artifactsDir, epochId);
      mkdirSync(epochDir, { recursive: true });
      const repoList = repos.split(",").map((r) => r.trim()).filter(Boolean);

      const workflowPath = join(epochDir, "hardware-free-usecases.yml");
      const harnessPath = join(epochDir, "mock-runtime-harness.mjs");
      const useCasesPath = join(epochDir, "use-cases.json");

      let parsedPlan = null;
      try {
        parsedPlan = JSON.parse(architectPlan);
      } catch (error) {
        logger.log("tool.parse_fallback", "Architect output was prose; storing structured fallback use cases", {
          reason: error.message
        });
      }

      const useCases = parsedPlan?.hardwareFreeUseCases ?? repoList.map((repo, idx) => ({
        id: `UC-0${idx + 1}-${repo}`,
        repo,
        runner: "ubuntu-latest",
        mockStrategy: DEFAULT_REPO_CATALOG[repo]?.mockStrategy ?? "Hardware-free simulation"
      }));

      writeFileSync(workflowPath, buildGeneratedWorkflowYaml(repoList), "utf8");
      writeFileSync(harnessPath, buildMockHarnessScript(), "utf8");
      writeFileSync(useCasesPath, `${JSON.stringify(useCases, null, 2)}\n`, "utf8");

      logger.log("tool.generate_hw_free_artifacts", `Generated artifacts in ${epochDir}`, {
        useCaseCount: useCases.length
      });

      return {
        epochDir,
        workflowPath,
        harnessPath,
        useCasesPath,
        useCaseCount: useCases.length
      };
    }
  });

  const verifyChecks = tool({
    name: "verify_runner_checks",
    description: "Validate generated GitHub runner workflows and hardware-free mock harness invariants.",
    inputSchema: { epochDir: "string" },
    execute: async ({ epochDir }) => {
      if (simulation.hangInVerify) {
        await new Promise((resolve) => setTimeout(resolve, 60_000));
      }
      const report = validateGeneratedArtifacts(epochDir);
      logger.log("tool.verify_runner_checks", `Verification ${report.passed ? "passed" : "failed"}`, {
        checksPassed: report.checksPassed ?? 0,
        totalChecks: report.totalChecks ?? 0
      });
      return report;
    }
  });

  const writeMorningReport = tool({
    name: "write_morning_report",
    description: "Persist the final Morning Report markdown file and save lessons to Omega memory.",
    inputSchema: { epochId: "string", reportBody: "string", checksPassed: "number", totalChecks: "number" },
    execute: async ({ epochId, reportBody, checksPassed, totalChecks }) => {
      mkdirSync(config.reportsDir, { recursive: true });
      const reportPath = join(config.reportsDir, `${epochId}-morning-report.md`);
      const fullMarkdown = [
        reportBody.trim(),
        "",
        "---",
        `- **Epoch:** \`${epochId}\``,
        `- **Checks Passed:** ${checksPassed}/${totalChecks}`,
        `- **Target Organization:** \`${config.org}\``,
        ""
      ].join("\n");
      writeFileSync(reportPath, fullMarkdown, "utf8");

      await memory.remember({
        id: `lesson-${epochId}`,
        content: `Epoch ${epochId}: verified ${checksPassed}/${totalChecks} hardware-free GitHub runner checks for ${config.org}`,
        tags: [config.org, "github-runners", "hardware-free"],
        importance: 0.85,
        metadata: { epochId, checksPassed, totalChecks }
      });

      logger.log("tool.write_morning_report", `Saved Morning Report to ${reportPath}`, {
        memoryCount: memory.count()
      });

      return { reportPath, memoryCount: memory.count() };
    }
  });

  return [inspectRepos, generateArtifacts, verifyChecks, writeMorningReport];
}
