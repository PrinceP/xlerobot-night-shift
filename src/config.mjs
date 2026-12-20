import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Default target repositories in the thingtank-in XLeRobot stack and their
 * known hardware boundaries that must be mocked on GitHub Actions runners.
 */
export const DEFAULT_REPO_CATALOG = Object.freeze({
  xlerobot_architecture: {
    language: "Markdown",
    hardwareTouchpoints: ["System architecture spec", "Unix socket JSON-RPC contract", "ONNX handoff contract"],
    mockStrategy: "Validate architecture contract invariants and cross-repo schema alignment"
  },
  xlerobot_rust: {
    language: "Rust",
    hardwareTouchpoints: ["Feetech STS3215 serial bus (/dev/tty*)", "3x V4L2 USB cameras (/dev/video*)", "Jetson Orin Unix socket runtime"],
    mockStrategy: "Run runtime against sim_backend + virtual Unix socket JSON-RPC client without serial/camera devices"
  },
  xlerobot_teleops: {
    language: "Rust",
    hardwareTouchpoints: ["xlerobot_runtime Unix socket", "Browser WebSocket video/intent relay"],
    mockStrategy: "Spawn mock JSON-RPC Unix socket server and test WebSocket/HTTP teleop intents headlessly"
  },
  xlerobot_calibrate: {
    language: "Rust/Python",
    hardwareTouchpoints: ["SO-101 arm servo registers", "MuJoCo digital twin"],
    mockStrategy: "Run MuJoCo twin sweep collision checks and mock register read/write state transitions"
  },
  xlerobot_rl: {
    language: "Python",
    hardwareTouchpoints: ["MuJoCo headless physics", "ONNX policy export + contract gate"],
    mockStrategy: "Run headless MuJoCo env smoke tests with MUJOCO_GL=osmesa/egl and verify ONNX export contract"
  }
});

/**
 * Load `.env` from the project root into a plain object without mutating process.env
 * unless keys are not already present.
 */
export function loadEnvFile(rootDir) {
  const envPath = join(rootDir, ".env");
  const loaded = {};
  if (!existsSync(envPath)) return loaded;

  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const rawValue = line.slice(eqIndex + 1).trim();
    const unquoted = rawValue.replace(/^(['"])(.*)\1$/, "$2");
    loaded[key] = unquoted;
    if (process.env[key] === undefined && unquoted.length > 0) {
      process.env[key] = unquoted;
    }
  }
  return loaded;
}

/**
 * Resolve runtime paths and configuration for a Night Shift run.
 */
export function loadConfig(rootDir = process.cwd(), env = process.env) {
  const resolvedRoot = resolve(rootDir);
  loadEnvFile(resolvedRoot);

  const org = (env.THINGTANK_ORG || "thingtank-in").trim();
  const repoList = (env.THINGTANK_REPOS || Object.keys(DEFAULT_REPO_CATALOG).join(","))
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    rootDir: resolvedRoot,
    stateDir: join(resolvedRoot, "state"),
    sandboxesDir: join(resolvedRoot, "sandboxes"),
    runsDir: join(resolvedRoot, "runs"),
    artifactsDir: join(resolvedRoot, "artifacts"),
    reportsDir: join(resolvedRoot, "reports"),
    scheduleFile: join(resolvedRoot, "nightly.schedule.json"),
    org,
    repos: repoList,
    localReposDir: env.THINGTANK_LOCAL_DIR ? resolve(env.THINGTANK_LOCAL_DIR) : null,
    githubToken: env.GITHUB_TOKEN || "",
    geminiApiKey: env.GEMINI_API_KEY || "",
    liveModelSpec: env.OMEGA_LIVE_MODEL || (env.GEMINI_API_KEY ? "gemini:gemini-2.5-flash" : ""),
    runRealChecks: env.RUN_REAL_CHECKS === "1",
    keepSandboxes: env.KEEP_SANDBOXES === "1",
    useTirionWorker: env.USE_TIRION_WORKER === "1",
    tirionCmd: env.TIRION_CMD || (existsSync("/Users/prince/tirion/tirion-docker.sh") ? "/Users/prince/tirion/tirion-docker.sh" : "tirion")
  };
}
