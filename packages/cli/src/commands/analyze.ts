import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { completeWithOptionalStreaming } from "../ai/completion.js";
import {
  createAiClient as createDefaultAiClient,
  resolveAiRouting
} from "../ai/provider.js";
import { buildAnalyzeMessages } from "../ai/prompts.js";
import { enrichSnapshotWithAi } from "../ai/snapshotEnrichment.js";
import type { AiClient } from "../ai/types.js";
import { allFrameworks, createProjectMap } from "../analyzers/pipeline/index.js";
import { acquireLock } from "../cache/analysisLock.js";
import { inspectSnapshot, saveSnapshot } from "../cache/snapshot.js";
import { writeAgentNavigationFiles } from "../cache/agentNavigation.js";
import { resolveEffectiveConfig, type DevmapConfig } from "../utils/config.js";
import { DevmapError } from "../utils/errors.js";
import { output, withJsonOutput } from "../utils/output.js";

export type AnalyzeOptions = {
  fresh?: boolean;
  json?: boolean;
  /**
   * Skip every AI call (domain inference, snapshot enrichment, architecture
   * interpretation). The result is purely static analysis. Used by non-CLI
   * front-ends such as the MCP server, which must not spend the user's AI
   * quota or send metadata to a provider unless explicitly allowed.
   */
  offline?: boolean;
};

export type AnalyzeDependencies = {
  loadConfig?: () => Promise<DevmapConfig | null>;
  createAiClient?: (config: DevmapConfig) => AiClient;
};

export async function analyzeCommand(
  target = ".",
  options: AnalyzeOptions = {},
  dependencies: AnalyzeDependencies = {}
): Promise<void> {
  if (options.json) {
    await withJsonOutput(async () => {
      const snapshot = await withAnalysisLock(target, () => runAnalyze(target, options, dependencies));
      output.json(snapshot);
    });
    return;
  }

  await withAnalysisLock(target, () => runAnalyze(target, options, dependencies));
}

/**
 * Hold `.devmap/analyze.lock` while the CLI analyzes, so it never writes the
 * snapshot at the same time as another `devmap analyze` or an MCP server's
 * refresh. Only `analyzeCommand` takes it: `runAnalyze` is also called by the MCP
 * refresher, which holds the same lock itself.
 */
async function withAnalysisLock<T>(target: string, run: () => Promise<T>): Promise<T> {
  const projectRoot = resolve(target);
  const isDirectory = await stat(projectRoot).then((info) => info.isDirectory(), () => false);
  // A missing target keeps failing in the analyzer with its own message
  // instead of getting a stray .devmap folder from the lock.
  if (!isDirectory) return run();

  const release = await acquireLock(projectRoot);
  try {
    return await run();
  } finally {
    await release();
  }
}

/**
 * Core analyze pipeline, shared by the CLI and other front-ends (e.g. an MCP server).
 * Writes `.devmap/snapshot.json` and the agent navigation files. Human-facing
 * output goes through `output.*`, so call it inside `withJsonOutput` to stay silent.
 * Pass `offline: true` to run static analysis only.
 */
export async function runAnalyze(
  target: string,
  options: AnalyzeOptions,
  dependencies: AnalyzeDependencies
): Promise<Awaited<ReturnType<typeof createProjectMap>>> {
  const projectRoot = resolve(target);

  output.section("DevMap Analyze");

  // Built here so the command owns config and client lifecycle, and the
  // pipeline stays independent of AI provider specifics.
  const callAI = options.offline ? undefined : await buildCallAI(projectRoot, dependencies);

  let snapshot = await createProjectMap(projectRoot, callAI);
  const previous = options.fresh ? { status: "missing" as const } : await inspectSnapshot(projectRoot);

  if (previous.status === "valid" && previous.snapshot.fingerprint === snapshot.fingerprint) {
    await writeAgentNavigationFiles(projectRoot, previous.snapshot);
    printSnapshot(previous.snapshot);
    output.success("Project is unchanged. Reused existing snapshot.");
    return printOrGenerateInterpretation(
      projectRoot,
      previous.snapshot,
      options,
      dependencies
    );
  }

  if (!options.offline) {
    snapshot = await enrichSnapshot(snapshot, projectRoot, options, dependencies);
  }
  await saveSnapshot(projectRoot, snapshot);
  const navigation = await writeAgentNavigationFiles(projectRoot, snapshot);
  printSnapshot(snapshot);

  output.success("Snapshot saved to .devmap/snapshot.json");
  output.success(navigation.areaPaths.length > 0
    ? "Agent navigation saved to .devmap/index.json, .devmap/areas/ and .devmap/features/"
    : "Agent navigation saved to .devmap/index.json and .devmap/features/");
  if (snapshot.operations?.operations.length) {
    output.note("Ask the operation map: devmap trace <route or file>, devmap data <Model>");
  }
  if (options.fresh) {
    output.success("Fresh analysis completed");
  }

  return printOrGenerateInterpretation(projectRoot, snapshot, options, dependencies);
}

async function enrichSnapshot(
  snapshot: Awaited<ReturnType<typeof createProjectMap>>,
  projectRoot: string,
  options: AnalyzeOptions,
  dependencies: AnalyzeDependencies
): Promise<Awaited<ReturnType<typeof createProjectMap>>> {
  const loadConfig = dependencies.loadConfig
    ?? (() => resolveEffectiveConfig(projectRoot));
  const config = await loadConfig();
  if (!config?.apiKey) {
    return snapshot;
  }

  const createAiClient = dependencies.createAiClient
    ?? createDefaultAiClient;
  const client = createAiClient(config);
  const routing = resolveAiRouting(config, "analyze");

  const enriched = await enrichSnapshotWithAi(
    snapshot,
    client,
    routing.model,
    routing.fallbackModels
  );

  if (enriched !== snapshot) {
    output.note("Snapshot file index enriched with AI metadata.");
  }

  return enriched;
}

/**
 * Wraps the AI client for domain inference. Returns `undefined` without an API
 * key, so `createProjectMap` skips inference and runs static analysis only.
 * One user message in, one string out: the prompt is already structured in
 * `domainInference.ts`, so no system prompt is added here.
 */
async function buildCallAI(
  projectRoot: string,
  dependencies: AnalyzeDependencies
): Promise<((prompt: string) => Promise<string>) | undefined> {
  const loadConfig = dependencies.loadConfig
    ?? (() => resolveEffectiveConfig(projectRoot));
  const config = await loadConfig();

  if (!config?.apiKey) return undefined;

  const createAiClient = dependencies.createAiClient ?? createDefaultAiClient;
  const client = createAiClient(config);
  const routing = resolveAiRouting(config, "analyze");

  return async (prompt: string): Promise<string> => {
    const result = await client.complete({
      messages: [{ role: "user", content: prompt }],
      model: routing.model,
      fallbackModels: routing.fallbackModels,
      maxCompletionTokens: 600, // domain inference returns a small JSON object
      temperature: 0.1 // keeps the JSON output consistent
    });
    return result.content;
  };
}

function printSnapshot(
  snapshot: Awaited<ReturnType<typeof createProjectMap>>
): void {
  output.keyValue("Project", snapshot.project.name);
  output.keyValue("Framework", snapshot.project.framework);
  output.keyValue(
    "Workspace Frameworks",
    allFrameworks(snapshot.project).join(", ") || "none detected"
  );
  output.keyValue("Language", snapshot.project.language);
  output.keyValue("Package Manager", snapshot.project.packageManager);
  output.keyValue("Files", snapshot.stats.relevantFiles);
  output.keyValue("Lines", snapshot.stats.totalLines);
  if (snapshot.operations) {
    output.keyValue("Operations", snapshot.operations.operations.length);
  }

  for (const warning of snapshot.warnings ?? []) {
    output.warning(warning);
    output.note("Fix package.json and run devmap analyze --fresh.");
  }

  printList("Entry Points", snapshot.entryPoints);
  printList(
    "Critical Files",
    snapshot.criticalFiles.map((file) => `${file.path} (${file.reasons.join(", ")})`)
  );
  printList("Routes", snapshot.routes.map((route) => `${route.path} -> ${route.file}`));
  printList("External Services", snapshot.externalServices);
  printList("Features", snapshot.features.map((feature) => feature.name));

  if (snapshot.domain) {
    output.section("Domain");
    output.keyValue("Type", snapshot.domain.domain);
    output.item(snapshot.domain.summary);
  }

  if (snapshot.database) {
    output.section("Database");
    output.item(snapshot.database.provider);
    for (const other of snapshot.database.additional ?? []) {
      output.item(other);
    }
  }

}

function printList(title: string, values: string[]): void {
  output.section(title);
  if (values.length === 0) {
    output.note("None detected yet");
    return;
  }

  for (const value of values) {
    output.item(value);
  }
}

async function printOrGenerateInterpretation(
  projectRoot: string,
  snapshot: Awaited<ReturnType<typeof createProjectMap>>,
  options: AnalyzeOptions,
  dependencies: AnalyzeDependencies
): Promise<Awaited<ReturnType<typeof createProjectMap>>> {
  if (options.offline) {
    return snapshot;
  }

  if (snapshot.ai && !options.fresh) {
    output.section("Architecture");
    output.markdown(snapshot.ai.architecture);
    output.note(formatAiMetadata(snapshot.ai.model, snapshot.ai.usage, true));
    return snapshot;
  }

  const loadConfig = dependencies.loadConfig
    ?? (() => resolveEffectiveConfig(projectRoot));
  const config = await loadConfig();
  if (!config?.apiKey) {
    output.note("AI architecture interpretation is not configured. Run devmap config key to enable it.");
    return snapshot;
  }

  const createAiClient = dependencies.createAiClient
    ?? createDefaultAiClient;
  const client = createAiClient(config);
  const routing = resolveAiRouting(config, "analyze");
  const model = routing.model;

  output.step(`Interpreting architecture with ${model}`);

  try {
    const execution = await completeWithOptionalStreaming(client, {
      messages: buildAnalyzeMessages(snapshot),
      model,
      fallbackModels: routing.fallbackModels,
      maxCompletionTokens: 1800,
      temperature: 0.2
    }, !options.json, () => output.section("Architecture"));
    const interpretation = execution.result;
    const updatedSnapshot = {
      ...snapshot,
      ai: {
        architecture: interpretation.content,
        model: interpretation.model,
        generatedAt: new Date().toISOString(),
        ...(interpretation.usage ? { usage: interpretation.usage } : {})
      }
    };

    await saveSnapshot(projectRoot, updatedSnapshot);
    if (!execution.streamed) {
      output.section("Architecture");
      output.markdown(interpretation.content);
    }
    output.note(formatAiMetadata(
      interpretation.model,
      interpretation.usage,
      false
    ));
    return updatedSnapshot;
  } catch (error) {
    if (!(error instanceof DevmapError)) {
      throw error;
    }

    output.warning(error.message);
    if (error.hint) {
      output.note(`Tip: ${error.hint}`);
    }
    output.note("Static analysis and snapshot were still completed successfully.");
    return snapshot;
  }
}

function formatAiMetadata(
  model: string,
  usage: NonNullable<Awaited<ReturnType<AiClient["complete"]>>["usage"]> | undefined,
  cached: boolean
): string {
  const values = [
    `Model: ${model}`,
    cached ? "Cached: yes" : "Cached: no"
  ];

  if (usage) {
    values.push(`Total tokens: ${usage.totalTokens}`);
  }

  return values.join(" | ");
}
