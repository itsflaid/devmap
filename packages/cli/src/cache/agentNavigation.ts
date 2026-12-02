import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FeatureInfo } from "../analyzers/features/index.js";
import { declaredModels, summarizeModels } from "../analyzers/operations/query.js";
import { allFrameworks, languageLabel, type ProjectMap } from "../analyzers/pipeline/index.js";
import { compareText } from "../utils/compare.js";
import { writeAreaFiles, type AreaFile } from "./areaFiles.js";

export type AgentNavigationWriteResult = {
  indexPath: string;
  featurePaths: string[];
  areaPaths: string[];
};

const INDEX_MODEL_LIMIT = 30;
const INDEX_AREA_WRITE_LIMIT = 5;

const FEATURE_INSTRUCTIONS = "Read this file first. Pick the relevant feature by keywords, open its feature map, then inspect only source files listed in sourcePriority. Do not read snapshot.json unless index.json and feature maps are insufficient.";

const OPERATION_INSTRUCTIONS = "Read this file first. For work on an endpoint, procedure, page, server action or data model, ask the operation map before opening files: operations.areas groups every operation, and each area file lists them one per line (`devmap map <area>` prints the same); then `devmap trace <route, id or file>` (add --diagram for a sequence diagram) and `devmap data <Model>` (MCP: devmap_map, devmap_trace, devmap_data). A card names the file and line of each check, read and write. Its partial and note lines say what was not followed, and \"no check found\" does not mean public. For anything the map does not cover, pick a feature by keywords, open its feature map, then inspect only source files listed in sourcePriority. Do not read snapshot.json unless these are insufficient.";

type AgentFeatureIndex = {
  id: string;
  name: string;
  summary: string;
  keywords: string[];
  criticalFiles: string[];
  map: string;
};

export async function writeAgentNavigationFiles(
  projectRoot: string,
  snapshot: ProjectMap
): Promise<AgentNavigationWriteResult> {
  const devmapDirectory = join(projectRoot, ".devmap");
  const featureDirectory = join(devmapDirectory, "features");
  await mkdir(featureDirectory, { recursive: true });
  await removeStaleFeatureMaps(featureDirectory);

  // Two features can slug to the same id ("Checklist Item Management" and
  // "checklist-item Management"). Both stay reachable: the later one gets a
  // numeric suffix instead of silently disappearing from the index.
  const ids = assignFeatureIds(snapshot.features);
  const featureIndexes = snapshot.features.map((feature, index) =>
    createFeatureIndex(feature, ids[index], snapshot)
  );
  const featurePaths: string[] = [];

  for (const [index, feature] of snapshot.features.entries()) {
    const id = ids[index];
    const path = join(featureDirectory, `${id}.json`);
    await writeJson(path, createFeatureMap(id, feature, snapshot));
    featurePaths.push(path);
  }

  const areaFiles = await writeAreaFiles(projectRoot, snapshot);
  const operations = createOperationIndex(snapshot, areaFiles);
  const indexPath = join(devmapDirectory, "index.json");
  await writeJson(indexPath, {
    project: {
      name: snapshot.project.name,
      framework: snapshot.project.framework,
      frameworks: allFrameworks(snapshot.project),
      language: snapshot.project.language,
      packageManager: snapshot.project.packageManager,
      projectTypes: snapshot.project.projectTypes,
      workspaceType: snapshot.project.workspaceType,
      summary: createProjectSummary(snapshot)
    },
    generatedAt: snapshot.generatedAt,
    agentInstructions: operations ? OPERATION_INSTRUCTIONS : FEATURE_INSTRUCTIONS,
    ...(operations ? { operations } : {}),
    entryPoints: snapshot.entryPoints.slice(0, 8),
    criticalFiles: selectIndexCriticalFiles(snapshot),
    features: featureIndexes,
    snapshot: {
      path: ".devmap/snapshot.json",
      usage: "last_resort_or_web_ai_copy_context"
    }
  });

  return { indexPath, featurePaths, areaPaths: areaFiles.map(({ file }) => join(projectRoot, file)) };
}

/**
 * What the operation map holds and how to ask it. The cards stay in the
 * snapshot: reading them one query at a time costs far less context.
 */
function createOperationIndex(snapshot: ProjectMap, areaFiles: AreaFile[]) {
  const map = snapshot.operations;
  if (!map || map.operations.length === 0) return undefined;
  const count = (kind: string) => map.operations.filter((operation) => operation.kind === kind).length;
  const models = summarizeModels(map, declaredModels(snapshot.entityGraph))
    .filter((model) => model.reads + model.writes > 0)
    .sort((left, right) => right.operations - left.operations || compareText(left.model, right.model))
    .map((model) => model.model);

  return {
    counts: {
      endpoints: count("endpoint"),
      procedures: count("procedure"),
      pages: count("page"),
      actions: count("action"),
      ...(count("command") > 0 ? { commands: count("command") } : {}),
      ...(count("export") > 0 ? { exports: count("export") } : {})
    },
    ...(areaFiles.length > 0 ? { areas: areaFiles.map(createAreaEntry) } : {}),
    dataModels: models.slice(0, INDEX_MODEL_LIMIT),
    ...(models.length > INDEX_MODEL_LIMIT ? { moreDataModels: models.length - INDEX_MODEL_LIMIT } : {}),
    ...(map.notes.length > 0 ? { notes: map.notes } : {}),
    commands: {
      map: "devmap map",
      area: "devmap map <area>",
      list: "devmap trace",
      trace: "devmap trace <route, id or file>",
      diagram: "devmap trace <route, id or file> --diagram",
      data: "devmap data <Model>"
    },
    mcpTools: ["devmap_map", "devmap_trace", "devmap_data"]
  };
}

function createAreaEntry({ area, file }: AreaFile) {
  const hidden = area.writes.length - INDEX_AREA_WRITE_LIMIT;
  return {
    name: area.name,
    operations: area.operations.length,
    ...(area.writes.length > 0 ? { writes: area.writes.slice(0, INDEX_AREA_WRITE_LIMIT) } : {}),
    ...(hidden > 0 ? { moreWrites: hidden } : {}),
    file
  };
}

function createFeatureIndex(feature: FeatureInfo, id: string, snapshot: ProjectMap): AgentFeatureIndex {
  return {
    id,
    name: feature.name,
    summary: feature.purpose,
    keywords: feature.searchTerms.slice(0, 8),
    criticalFiles: selectCriticalFiles(feature, snapshot),
    map: `.devmap/features/${id}.json`
  };
}

function createFeatureMap(id: string, feature: FeatureInfo, snapshot: ProjectMap) {
  const entryPoints = [...new Set([
    ...(feature.entryPoint ? [feature.entryPoint] : []),
    ...feature.entryPoints
  ])];
  const relatedFiles = feature.files
    .filter((path) => snapshot.fileIndex[path])
    .map((path) => ({
      path,
      role: snapshot.fileIndex[path]?.purpose ?? `Supports ${feature.name}.`
    }));
  const featureOrder = new Map(feature.files.map((path, index) => [path, index]));
  const sourcePriority = [...relatedFiles]
    .sort((left, right) => {
      const leftEntry = Number(entryPoints.includes(left.path));
      const rightEntry = Number(entryPoints.includes(right.path));
      return rightEntry - leftEntry
        || (featureOrder.get(left.path) ?? Number.MAX_SAFE_INTEGER)
          - (featureOrder.get(right.path) ?? Number.MAX_SAFE_INTEGER)
        || (snapshot.fileIndex[right.path]?.importance ?? 0)
          - (snapshot.fileIndex[left.path]?.importance ?? 0)
        || compareText(left.path, right.path);
    })
    .map((file) => file.path)
    .slice(0, 8);
  const flow = feature.businessFlow.filter((step) =>
    !/^Identify files related to /i.test(step)
  );

  return {
    id,
    name: feature.name,
    summary: feature.purpose,
    entryPoints,
    criticalFiles: selectCriticalFiles(feature, snapshot),
    relatedFiles,
    ...(flow.length > 1 ? { flow } : {}),
    keywords: feature.searchTerms.slice(0, 12),
    sourcePriority,
    confidence: feature.confidence
  };
}

function selectIndexCriticalFiles(snapshot: ProjectMap): string[] {
  const candidates = new Set<string>();

  for (const path of snapshot.entryPoints) {
    candidates.add(path);
  }

  for (const feature of snapshot.features) {
    if (feature.name === "Documentation") continue;
    if (feature.entryPoint) candidates.add(feature.entryPoint);
    feature.entryPoints.forEach((path) => candidates.add(path));
    feature.files.forEach((path) => candidates.add(path));
  }

  for (const flow of snapshot.flows) {
    if (flow.entryPoint) candidates.add(flow.entryPoint);
    flow.steps.forEach((step) => {
      if (step.file) candidates.add(step.file);
    });
  }

  for (const critical of snapshot.criticalFiles) {
    candidates.add(critical.path);
  }

  const entryDistance = computeEntryDistance(snapshot);

  return [...candidates]
    .filter((path) => {
      const metadata = snapshot.fileIndex[path];
      return metadata && metadata.scope !== "docs" && metadata.scope !== "test";
    })
    .sort((left, right) =>
      calculateStartHereScore(right, snapshot, entryDistance) - calculateStartHereScore(left, snapshot, entryDistance)
      || compareText(left, right)
    )
    .slice(0, 8);
}

// BFS distance from the nearest entry point over the resolved dependency graph.
// Lets the start-here score prefer a file the entry point imports directly over
// one several imports deeper; generic importance does not track call-graph order.
function computeEntryDistance(snapshot: ProjectMap): Map<string, number> {
  const distance = new Map<string, number>();
  const queue: string[] = [];

  for (const entry of snapshot.entryPoints) {
    if (!distance.has(entry)) {
      distance.set(entry, 0);
      queue.push(entry);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift() as string;
    const currentDistance = distance.get(current) ?? 0;
    for (const dependency of snapshot.fileGraph[current] ?? []) {
      if (!distance.has(dependency)) {
        distance.set(dependency, currentDistance + 1);
        queue.push(dependency);
      }
    }
  }

  return distance;
}

function calculateStartHereScore(
  path: string,
  snapshot: ProjectMap,
  entryDistance: Map<string, number>
): number {
  const metadata = snapshot.fileIndex[path];
  const entryIndex = snapshot.entryPoints.indexOf(path);
  const flowOwnership = snapshot.flows.filter((flow) =>
    flow.entryPoint === path || flow.steps.some((step) => step.file === path)
  ).length;
  const featureOwnership = snapshot.features.filter((feature) =>
    feature.entryPoint === path || feature.entryPoints.includes(path)
  ).length;
  const commandBonus = metadata?.scope === "cli" ? 500 : 0;
  const commandPathBonus = /(^|\/)commands?\//.test(path) ? 300 : 0;
  const distance = entryDistance.get(path);
  const entryProximityBonus = distance === undefined ? 0 : Math.max(0, 200 - distance * 60);

  return (entryIndex >= 0 ? 1_000_000 - entryIndex * 10_000 : 0)
    + commandBonus
    + commandPathBonus
    + entryProximityBonus
    + flowOwnership * 120
    + featureOwnership * 100
    + (metadata?.featureRefs.length ?? 0) * 40
    + (metadata?.importance ?? 0);
}

function selectCriticalFiles(feature: FeatureInfo, snapshot: ProjectMap): string[] {
  const featureFiles = new Set(feature.files);
  const critical = snapshot.criticalFiles
    .filter((file) => featureFiles.has(file.path))
    .map((file) => file.path);

  if (critical.length > 0) {
    return critical.slice(0, 5);
  }

  return [...feature.files]
    .filter((path) => snapshot.fileIndex[path])
    .sort((left, right) =>
      (snapshot.fileIndex[right]?.importance ?? 0)
      - (snapshot.fileIndex[left]?.importance ?? 0)
      || compareText(left, right)
    )
    .slice(0, 5);
}

function createProjectSummary(snapshot: ProjectMap): string {
  const language = languageLabel(snapshot.project.language);
  const projectKind = describeProjectKind(snapshot);
  const featureNames = snapshot.features
    .filter((feature) => feature.confidence !== "low")
    .map((feature) => feature.name)
    .slice(0, 4);
  const featureText = featureNames.length > 0
    ? ` Main capabilities: ${featureNames.join(", ")}.`
    : "";
  const description = snapshot.project.description?.trim();
  const descriptionText = description
    ? ` ${description.replace(/[.!?]+$/, "")}.`
    : "";

  return `${snapshot.project.name} is a ${language} ${projectKind}.${descriptionText}${featureText}`;
}

function describeProjectKind(snapshot: ProjectMap): string {
  const workspace = snapshot.project.workspaceType === "monorepo" ? "monorepo" : "project";
  const types = snapshot.project.projectTypes;
  const kinds: string[] = [];

  if (types.includes("node-cli")) kinds.push("Node.js CLI");
  if (types.includes("web-app")) kinds.push("web application");
  if (types.includes("api-service")) kinds.push("API service");
  if (types.includes("library")) kinds.push("reusable library");
  if (types.includes("vscode-extension")) kinds.push("VS Code extension");

  if (kinds.length === 0) return workspace;
  if (kinds.length === 1) {
    const kind = kinds[0];
    if (kind === "Node.js CLI") return `${workspace} centered on a ${kind}`;
    return `${workspace} containing a ${kind}`;
  }

  return `${workspace} containing ${kinds.slice(0, -1).join(", ")} and ${kinds[kinds.length - 1]}`;
}

function featureId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "feature";
}

function assignFeatureIds(features: FeatureInfo[]): string[] {
  const taken = new Set<string>();
  return features.map((feature) => {
    const base = featureId(feature.name);
    let id = base;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
    taken.add(id);
    return id;
  });
}

async function removeStaleFeatureMaps(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => unlink(join(directory, entry.name))));
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
