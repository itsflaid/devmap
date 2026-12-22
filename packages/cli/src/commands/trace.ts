import { resolve } from "node:path";
import { buildTraceDiagram } from "../analyzers/operations/diagram.js";
import { describeUiFile, findUiFiles, type UiFile } from "../analyzers/operations/ui.js";
import { formatModels, formatModelUsage, formatOperations, formatUiFile } from "../analyzers/operations/format.js";
import {
  declaredModels,
  findOperations,
  modelUsage,
  resolveModel,
  summarizeModels,
  type ModelSummary,
  type ModelUsage
} from "../analyzers/operations/query.js";
import type { Operation, OperationMap, SharedHelper } from "../analyzers/operations/index.js";
import type { ProjectMap } from "../analyzers/pipeline/index.js";
import { loadSnapshot, type LoadedSnapshot } from "../cache/snapshot.js";
import { DevmapError } from "../utils/errors.js";
import { output, withJsonOutput } from "../utils/output.js";

/** `devmap trace` and `devmap data`: questions answered from the operation map. */

export const DEFAULT_TRACE_LIMIT = 5;
export const DEFAULT_LIST_LIMIT = 150;
export const DEFAULT_USE_LIMIT = 40;

export type TraceOptions = {
  json?: boolean;
  projectRoot?: string;
  /** Cards shown for a target, or ids shown without one. */
  limit?: number;
  /** Also draw each card as a sequence diagram. */
  diagram?: boolean;
  /** A snapshot the caller already loaded. */
  loaded?: LoadedSnapshot;
};

export type TraceResult = {
  status: "ok";
  target?: string;
  /** Operations that match; all of them when there is no target. */
  total: number;
  ids: string[];
  operations: Operation[];
  shared: SharedHelper[];
  notes: string[];
  /** Mermaid sequence diagrams, one per card shown; only with `diagram`. */
  diagrams?: string[];
  /** Set when the target is a UI file rather than an operation. */
  file?: UiFile;
  text: string;
  snapshot: { generatedAt: string; stale: boolean };
};

export type DataOptions = {
  json?: boolean;
  projectRoot?: string;
  access?: "read" | "write";
  limit?: number;
  loaded?: LoadedSnapshot;
};

export type DataResult = {
  status: "ok";
  models?: ModelSummary[];
  usage?: ModelUsage;
  text: string;
  snapshot: { generatedAt: string; stale: boolean };
};

export async function traceCommand(target: string | undefined, options: TraceOptions = {}): Promise<void> {
  if (options.json) {
    await withJsonOutput(async () => {
      const { text: _text, ...result } = await runTrace(target, options);
      output.json(result);
    });
    return;
  }
  const result = await runTrace(target, options);
  print(`DevMap — trace${result.target ? `: ${result.target}` : ""}`, result);
}

export async function dataCommand(model: string | undefined, options: DataOptions = {}): Promise<void> {
  if (options.json) {
    await withJsonOutput(async () => {
      const { text: _text, ...result } = await runData(model, options);
      output.json(result);
    });
    return;
  }
  const result = await runData(model, options);
  print(`DevMap — data${result.usage ? `: ${result.usage.model}` : ""}`, result);
}

function print(title: string, result: { text: string; snapshot: { stale: boolean } }): void {
  output.section(title);
  if (result.snapshot.stale) {
    output.warning("Snapshot is stale: this may not reflect the latest code.");
    output.note("Run devmap analyze --fresh, then repeat the command.");
  }
  output.plain(result.text);
}

export async function runTrace(target: string | undefined, options: TraceOptions): Promise<TraceResult> {
  const { snapshot, stale } = options.loaded ?? await loadSnapshot(resolve(options.projectRoot ?? "."));
  const map = operationMapOf(snapshot);
  const meta = { generatedAt: snapshot.generatedAt, stale };
  const query = target?.trim();

  if (!query) {
    const limit = options.limit ?? DEFAULT_LIST_LIMIT;
    const ids = map.operations.slice(0, limit).map((operation) => operation.id);
    const hidden = map.operations.length - ids.length;
    const text = map.operations.length === 0
      ? "No operations were found. DevMap reads them from routes and server actions in JavaScript and TypeScript."
      : [
        `${map.operations.length} operations`,
        ...ids.map((id) => `  ${id}`),
        ...(hidden > 0 ? [`  +${hidden} more (raise the limit, or name a path to narrow down)`] : []),
        ...map.notes.map((note) => `note: ${note}`)
      ].join("\n");
    return {
      status: "ok", total: map.operations.length, ids, operations: [], shared: [], notes: map.notes, text, snapshot: meta
    };
  }

  const found = findOperations(map, query);
  const file = uiFileFor(map, query, found);
  // With a file card, the operations worth adding are the ones that file calls.
  const matches = file ? map.operations.filter((operation) => operation.callers.includes(file.file)) : found;
  if (matches.length === 0 && !file) {
    const close = closest(map, query);
    throw new DevmapError(
      `No operation matches "${query}".`,
      close.length > 0 ? `Closest: ${close.join(", ")}.` : "Run devmap trace without a target to list operations."
    );
  }

  const shown = matches.slice(0, options.limit ?? DEFAULT_TRACE_LIMIT);
  const rest = matches.slice(shown.length).map((operation) => operation.id);
  const diagrams = options.diagram ? shown.map(buildTraceDiagram) : undefined;
  const cards = rest.length > 0
    ? `${formatOperations(map, shown)}\n\n${rest.length} more match: ${rest.slice(0, 30).join(", ")}${
      rest.length > 30 ? ", …" : ""}`
    : formatOperations(map, shown);
  const answers = file
    ? [formatUiFile(file, matches.map((operation) => operation.id)), ...(shown.length > 0 ? [cards] : [])].join("\n\n")
    : cards;
  const text = diagrams?.length
    ? `${answers}\n\n${diagrams.map((diagram) => `\`\`\`mermaid\n${diagram}\n\`\`\``).join("\n\n")}`
    : answers;
  return {
    status: "ok",
    target: query,
    total: matches.length,
    ids: matches.map((operation) => operation.id),
    operations: shown,
    shared: map.shared,
    notes: map.notes,
    ...(diagrams ? { diagrams } : {}),
    ...(file ? { file } : {}),
    text,
    snapshot: meta
  };
}

export async function runData(model: string | undefined, options: DataOptions): Promise<DataResult> {
  const { snapshot, stale } = options.loaded ?? await loadSnapshot(resolve(options.projectRoot ?? "."));
  const map = operationMapOf(snapshot);
  const meta = { generatedAt: snapshot.generatedAt, stale };
  const entities = snapshot.entityGraph?.entities ?? [];
  const declared = declaredModels(snapshot.entityGraph);
  const query = model?.trim();

  if (!query) {
    const models = summarizeModels(map, declared);
    return { status: "ok", models, text: formatModels(models), snapshot: meta };
  }

  const name = resolveModel(map, query, declared);
  if (!name) {
    const known = summarizeModels(map, declared).map((summary) => summary.model);
    throw new DevmapError(
      `No data model matches "${query}".`,
      known.length > 0 ? `Known models: ${known.slice(0, 40).join(", ")}.` : "No data access was found in this project."
    );
  }

  const found = modelUsage(map, name);
  const usage: ModelUsage = {
    ...found,
    ...(options.access === "read" ? { writes: [] } : {}),
    ...(options.access === "write" ? { reads: [] } : {}),
    shared: found.shared.filter((item) => !options.access || item.access.access === options.access)
  };
  const fields = entities.find((entity) => entity.name === name)?.fields.filter((field) => !field.isRelation) ?? [];
  const text = formatModelUsage(usage, fields, options.limit ?? DEFAULT_USE_LIMIT, options.access);
  return { status: "ok", usage, text, snapshot: meta };
}

/**
 * The file a target names, unless an operation answers it better: one declared
 * in that file, or one whose id contains a target that is not a file name.
 */
function uiFileFor(map: OperationMap, query: string, found: Operation[]): UiFile | undefined {
  if (!map.ui) return undefined;
  const files = findUiFiles(map.ui, query);
  if (files.length === 0 || found.some((operation) => files.includes(operation.file))) return undefined;
  const named = found.some((operation) => operation.id.toLowerCase().includes(query.toLowerCase()));
  if (named && !/[./]/.test(query)) return undefined;
  if (files.length > 1) {
    throw new DevmapError(`"${query}" matches multiple files.`, `Be more specific: ${files.slice(0, 8).join(", ")}`);
  }
  return describeUiFile(map.ui, files[0]!);
}

function operationMapOf(snapshot: ProjectMap): OperationMap {
  if (!snapshot.operations) {
    throw new DevmapError(
      "This snapshot has no operation map.",
      "Run devmap analyze --fresh to rebuild the snapshot."
    );
  }
  return snapshot.operations;
}

/** Operations sharing the most words with a target that matched nothing. */
function closest(map: OperationMap, query: string): string[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  return map.operations
    .map((operation) => {
      const haystack = `${operation.id} ${operation.file}`.toLowerCase();
      return { id: operation.id, score: words.filter((word) => haystack.includes(word)).length };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 5)
    .map((candidate) => candidate.id);
}
