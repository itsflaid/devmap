import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { declaredModels, summarizeModels } from "../analyzers/operations/query.js";
import { allFrameworks, languageLabel, type ProjectMap } from "../analyzers/pipeline/index.js";
import { compareText } from "../utils/compare.js";
import { writeAreaFiles, type AreaFile } from "./areaFiles.js";

export type AgentNavigationWriteResult = {
  indexPath: string;
  areaPaths: string[];
};

const INDEX_MODEL_LIMIT = 30;
const INDEX_AREA_WRITE_LIMIT = 5;

const FILE_INSTRUCTIONS = "Read this file first, then open the entryPoints and criticalFiles it lists. Read snapshot.json only when that is not enough: its fileIndex holds a purpose and search terms for every file.";

const OPERATION_INSTRUCTIONS = "Read this file first. For work on an endpoint, procedure, page, server action or data model, ask the operation map before opening files: operations.areas groups every operation, and each area file lists them one per line (`devmap map <area>` prints the same); then `devmap trace <route, id or file>` (add --diagram for a sequence diagram) and `devmap data <Model>` (MCP: devmap_map, devmap_trace, devmap_data). A card names the file and line of each check, read and write. Its partial and note lines say what was not followed, and \"no check found\" does not mean public. For anything the map does not cover, open the entryPoints and criticalFiles above. Do not read snapshot.json unless these are insufficient.";

export async function writeAgentNavigationFiles(
  projectRoot: string,
  snapshot: ProjectMap
): Promise<AgentNavigationWriteResult> {
  const devmapDirectory = join(projectRoot, ".devmap");
  await mkdir(devmapDirectory, { recursive: true });
  // Older versions wrote one map per feature here.
  await rm(join(devmapDirectory, "features"), { recursive: true, force: true });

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
    agentInstructions: operations ? OPERATION_INSTRUCTIONS : FILE_INSTRUCTIONS,
    ...(operations ? { operations } : {}),
    entryPoints: snapshot.entryPoints.slice(0, 8),
    criticalFiles: selectIndexCriticalFiles(snapshot),
    snapshot: {
      path: ".devmap/snapshot.json",
      usage: "last_resort_or_web_ai_copy_context"
    }
  });

  return { indexPath, areaPaths: areaFiles.map(({ file }) => join(projectRoot, file)) };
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

function selectIndexCriticalFiles(snapshot: ProjectMap): string[] {
  const candidates = new Set<string>();

  for (const path of snapshot.entryPoints) {
    candidates.add(path);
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
  const commandBonus = metadata?.scope === "cli" ? 500 : 0;
  const commandPathBonus = /(^|\/)commands?\//.test(path) ? 300 : 0;
  const distance = entryDistance.get(path);
  const entryProximityBonus = distance === undefined ? 0 : Math.max(0, 200 - distance * 60);

  return (entryIndex >= 0 ? 1_000_000 - entryIndex * 10_000 : 0)
    + commandBonus
    + commandPathBonus
    + entryProximityBonus
    + (metadata?.importance ?? 0);
}

function createProjectSummary(snapshot: ProjectMap): string {
  const language = languageLabel(snapshot.project.language);
  const projectKind = describeProjectKind(snapshot);
  const areaNames = mainAreas(snapshot);
  const featureText = areaNames.length > 0
    ? ` Main areas: ${areaNames.join(", ")}.`
    : "";
  const description = snapshot.project.description?.trim();
  const descriptionText = description
    ? ` ${description.replace(/[.!?]+$/, "")}.`
    : "";

  return `${snapshot.project.name} is a ${language} ${projectKind}.${descriptionText}${featureText}`;
}

/** The largest areas of the operation map, without the catch-all `other`. */
function mainAreas(snapshot: ProjectMap): string[] {
  const sizes = new Map<string, number>();
  for (const operation of snapshot.operations?.operations ?? []) {
    if (!operation.area || operation.area === "other") continue;
    sizes.set(operation.area, (sizes.get(operation.area) ?? 0) + 1);
  }
  return [...sizes]
    .sort((left, right) => right[1] - left[1] || compareText(left[0], right[0]))
    .slice(0, 4)
    .map(([name]) => name);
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

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
