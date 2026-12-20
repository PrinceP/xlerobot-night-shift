import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { createCheckpointEventHandler, hasResumableCheckpoint, readSavedCheckpoint } from "./checkpoint.mjs";
import { createRunLogger } from "./logger.mjs";
import { PersistentNightShiftMemory } from "./memory.mjs";
import { createAgentModels } from "./model.mjs";
import { createNightShiftTools } from "./tools.mjs";

/**
 * Agent 1: Inspects thingtank-in robotics repos and designs hardware-free use-case tests.
 */
export function buildArchitectSpec(model) {
  return {
    id: "usecase-architect",
    name: "XLeRobot Use-Case Architect",
    instructions: [
      "You are the Use-Case Architect for thingtank-in XLeRobot robotics repositories.",
      "Design hardware-free tests and GitHub Actions ubuntu-latest workflows that verify core robot behaviors without physical SO-101 servos, USB cameras, or Jetson Orin hardware.",
      "Return concise JSON with a hardwareFreeUseCases array naming id, repo, title, runner, and mockBoundary."
    ].join(" "),
    model: model.id,
    tools: []
  };
}

/**
 * Agent 2: Reviews verification results and writes the Morning Report.
 */
export function buildVerifierSpec(model) {
  return {
    id: "runner-verifier",
    name: "CI Runner Verifier",
    instructions: [
      "You are the CI Runner Verifier for the Night Shift autonomous crew.",
      "Summarize the hardware-free GitHub runner and sandboxed thingtank-in test results honestly, highlight skipped platform-specific checks (like Linux-only v4l or MuJoCo), and produce a concise Markdown Morning Report."
    ].join(" "),
    model: model.id,
    tools: []
  };
}

/**
 * Multi-step Omega workflow joining both agents and deterministic tool supersteps.
 */
export function buildNightShiftWorkflow(architectModel, verifierModel) {
  return defineWorkflow({
    id: "xlerobot-night-shift-workflow",
    name: "XLeRobot Hardware-Free Night Shift",
    steps: [
      inputStep(),
      toolStep("prepare_sandboxes", "prepare_sandboxes", {
        arguments: { epochId: "{{input.epochId}}", org: "{{input.org}}", repos: "{{input.repos}}" },
        retry: { maxAttempts: 2, backoffMs: 100 }
      }),
      toolStep("inspect_repos", "inspect_thingtank_repos", {
        arguments: {
          org: "{{input.org}}",
          repos: "{{input.repos}}",
          sandboxReposJson: "{{nodes.prepare_sandboxes.content.sandboxReposJson}}"
        },
        retry: { maxAttempts: 3, backoffMs: 50 }
      }),
      agentStep("architect_plan", buildArchitectSpec(architectModel), {
        input: [
          "Organization: {{input.org}}",
          "Repos: {{input.repos}}",
          "Inventory: {{nodes.inspect_repos.content}}"
        ].join("\n")
      }),
      toolStep("generate_artifacts", "generate_hw_free_artifacts", {
        arguments: {
          epochId: "{{input.epochId}}",
          repos: "{{input.repos}}",
          architectPlan: "{{nodes.architect_plan.content}}"
        }
      }),
      toolStep("verify_checks", "verify_runner_checks", {
        arguments: {
          epochDir: "{{nodes.generate_artifacts.content.epochDir}}",
          harnessPath: "{{nodes.generate_artifacts.content.harnessPath}}",
          sandboxEpochDir: "{{nodes.prepare_sandboxes.content.sandboxEpochDir}}",
          sandboxReposJson: "{{nodes.prepare_sandboxes.content.sandboxReposJson}}"
        }
      }),
      agentStep("verifier_report", buildVerifierSpec(verifierModel), {
        input: [
          "Epoch: {{input.epochId}}",
          "Artifacts: {{nodes.generate_artifacts.content}}",
          "Verification summary: passed={{nodes.verify_checks.content.passed}}, checks={{nodes.verify_checks.content.checksPassed}}/{{nodes.verify_checks.content.totalChecks}}, sandbox={{nodes.verify_checks.content.sandboxPassed}} passed / {{nodes.verify_checks.content.sandboxFailed}} failed",
          "Details: {{nodes.verify_checks.content.sandboxResultsJson}}"
        ].join("\n")
      }),
      toolStep("persist_report", "write_morning_report", {
        arguments: {
          epochId: "{{input.epochId}}",
          reportBody: "{{nodes.verifier_report.content}}",
          checksPassed: "{{nodes.verify_checks.content.checksPassed}}",
          totalChecks: "{{nodes.verify_checks.content.totalChecks}}",
          sandboxPassed: "{{nodes.verify_checks.content.sandboxPassed}}",
          sandboxFailed: "{{nodes.verify_checks.content.sandboxFailed}}",
          sandboxSummary: "{{nodes.verify_checks.content.sandboxResultsJson}}"
        }
      }),
      outputStep("final", { inputFrom: "nodes.persist_report.content" })
    ]
  }).workflow;
}

/**
 * Create the Omega runtime, tool registry, and AgentWorkflowRunner wired with
 * write-through checkpointing and timestamped runs/ logging.
 */
export function createNightShiftRunner({ config, runId, forceScripted = false, simulation = {}, extraListener = null }) {
  const logger = createRunLogger(config.runsDir, runId);
  const memory = new PersistentNightShiftMemory(config.stateDir);
  const models = createAgentModels(config, { forceScripted });

  const tools = new ToolRegistry();
  for (const definition of createNightShiftTools({ config, logger, memory, simulation })) {
    tools.register(definition);
  }

  const providers = new ProviderRegistry().register(models.architectModel);
  if (models.verifierModel.id !== models.architectModel.id) {
    providers.register(models.verifierModel);
  }

  const runtime = new OmegaRuntime({ tools, providers });
  const onEvent = createCheckpointEventHandler(config.stateDir, logger, extraListener);
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [buildArchitectSpec(models.architectModel), buildVerifierSpec(models.verifierModel)],
    onEvent
  });

  return { runner, models, logger, memory };
}

/**
 * Execute a Night Shift run, automatically resuming from disk if an unfinished
 * checkpoint exists (unless forceFresh is true).
 */
export async function runOrResumeNightShift({
  config,
  epochId,
  forceFresh = false,
  forceScripted = false,
  simulation = {}
}) {
  const runId = `run-${epochId}-${Date.now()}`;
  const { runner, models, logger, memory } = createNightShiftRunner({
    config,
    runId,
    forceScripted,
    simulation
  });

  const workflow = buildNightShiftWorkflow(models.architectModel, models.verifierModel);
  const shouldResume = !forceFresh && hasResumableCheckpoint(config.stateDir);

  if (shouldResume) {
    const saved = readSavedCheckpoint(config.stateDir);
    logger.log("runner.resume", "Resuming Night Shift workflow from saved disk checkpoint", {
      previousRunId: saved.workflowRunId,
      superstep: saved.checkpoint.superstep,
      nextNodeIds: saved.checkpoint.nextNodeIds
    });
    const result = await runner.resume(workflow, { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint });
    logger.log("runner.finished", `Resumed run completed with status=${result.status}`);
    return { mode: models.mode, resumed: true, runId, logger, memory, result };
  }

  const input = {
    epochId,
    org: config.org,
    repos: config.repos.join(",")
  };
  logger.log("runner.start", "Starting fresh Night Shift workflow", { epochId, mode: models.mode });
  const result = await runner.run(workflow, { input });
  logger.log("runner.finished", `Run completed with status=${result.status}`);
  return { mode: models.mode, resumed: false, runId, logger, memory, result };
}
