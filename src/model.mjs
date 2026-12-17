import { createLiveModel, scriptedModel } from "@future-agi/omega-core/testing";

function extractLastUserMessage(request) {
  const messages = request?.messages ?? [];
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    if (messages[idx]?.role === "user") {
      return String(messages[idx].content ?? "");
    }
  }
  return "";
}

function buildArchitectScriptedModel() {
  return scriptedModel({
    id: "scripted-usecase-architect",
    turns: [
      (request) => {
        const promptText = extractLastUserMessage(request);
        const repoMatch = /repos:\s*([^\n]+)/i.exec(promptText);
        const repos = repoMatch ? repoMatch[1].trim() : "xlerobot_rust, xlerobot_teleops, xlerobot_calibrate";
        return {
          content: JSON.stringify({
            agent: "usecase-architect",
            targetRepos: repos,
            hardwareFreeUseCases: [
              {
                id: "UC-01-runtime-sim-socket",
                repo: "xlerobot_rust",
                title: "Boot xlerobot_runtime with sim_backend and verify JSON-RPC socket intents without /dev/tty* or /dev/video*",
                runner: "ubuntu-latest",
                mockBoundary: "Virtual Unix socket + sim_backend trait"
              },
              {
                id: "UC-02-teleops-ws-relay",
                repo: "xlerobot_teleops",
                title: "Verify browser WebSocket command relay against mock runtime JSON-RPC socket",
                runner: "ubuntu-latest",
                mockBoundary: "Mock JSON-RPC Unix socket server"
              },
              {
                id: "UC-03-calibrate-mujoco-twin",
                repo: "xlerobot_calibrate",
                title: "Validate SO-101 auto-calibration sweep clearance in headless MuJoCo digital twin",
                runner: "ubuntu-latest",
                mockBoundary: "Headless MuJoCo twin + fake STS3215 register map"
              },
              {
                id: "UC-04-rl-onnx-contract",
                repo: "xlerobot_rl",
                title: "Verify ONNX policy export shapes and contract compatibility with runtime",
                runner: "ubuntu-latest",
                mockBoundary: "Headless MUJOCO_GL=osmesa + ONNX contract fixture"
              }
            ]
          })
        };
      }
    ]
  });
}

function buildVerifierScriptedModel() {
  return scriptedModel({
    id: "scripted-runner-verifier",
    turns: [
      (request) => {
        const promptText = extractLastUserMessage(request);
        const summaryLine = /Verification summary:\s*([^\n]+)/i.exec(promptText)?.[1] ?? "All hardware-free runner checks passed.";
        return {
          content: [
            "# Night Shift Morning Report — thingtank-in Hardware-Free CI",
            "",
            `**Status:** ${summaryLine}`,
            "",
            "## Key Takeaways",
            "- Verified zero `/dev/tty*` or `/dev/video*` device requirements in generated GitHub Actions `ubuntu-latest` workflows.",
            "- Validated end-to-end JSON-RPC socket, WebSocket teleop relay, MuJoCo calibration twin, and ONNX contract test harnesses.",
            "- Saved workflow checkpoints and operational memory to disk for crash-safe resumption."
          ].join("\n")
        };
      }
    ]
  });
}

/**
 * Create model providers for both agents. Uses live Gemini when GEMINI_API_KEY
 * (or OMEGA_LIVE_MODEL) is configured, otherwise falls back to deterministic
 * scripted providers so offline runs and tests remain repeatable.
 */
export function createAgentModels(config, { forceScripted = false } = {}) {
  const useLive = !forceScripted && Boolean(config.liveModelSpec) && Boolean(config.geminiApiKey);
  if (useLive) {
    const liveProvider = createLiveModel(config.liveModelSpec, {
      env: {
        ...process.env,
        GEMINI_API_KEY: config.geminiApiKey,
        OMEGA_LIVE_MODEL: config.liveModelSpec
      }
    });
    return {
      mode: "live",
      architectModel: liveProvider,
      verifierModel: liveProvider
    };
  }

  return {
    mode: "scripted",
    architectModel: buildArchitectScriptedModel(),
    verifierModel: buildVerifierScriptedModel()
  };
}
