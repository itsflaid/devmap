import { lstat, mkdir, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { answersRequests, lacksCheck, type Operation } from "../analyzers/operations/index.js";
import { declaredModels, modelsOf, summarizeAreas, type AreaSummary } from "../analyzers/operations/query.js";
import { componentTree, type UiGraph } from "../analyzers/operations/ui.js";
import type { ProjectMap } from "../analyzers/pipeline/index.js";

/** `.devmap/areas/<id>.md`: one line per operation, readable without the CLI. */

export type AreaFile = { area: AreaSummary; file: string };

const NAME_LIMIT = 3;
const MODEL_LIMIT = 6;
const ID_LIMIT = 80;
// Windows cannot create files with these names, whatever the extension.
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

export async function writeAreaFiles(projectRoot: string, snapshot: ProjectMap): Promise<AreaFile[]> {
  const directory = join(projectRoot, ".devmap", "areas");
  await replaceSymlinkWithDirectory(directory);
  await removeStaleAreaFiles(directory);

  const map = snapshot.operations;
  if (!map) return [];
  const declared = declaredModels(snapshot.entityGraph);
  const areas = summarizeAreas(map, declared);
  if (areas.length === 0) return [];

  await mkdir(directory, { recursive: true });
  const ids = assignIds(areas.map((area) => area.name));
  return Promise.all(areas.map(async (area, index) => {
    const file = `.devmap/areas/${ids[index]}.md`;
    await writeFile(join(projectRoot, file), renderArea(area, declared, map.notes.length > 0, map.ui), "utf8");
    return { area, file };
  }));
}

export function renderArea(area: AreaSummary, declared: string[], hasNotes: boolean, ui?: UiGraph): string {
  const folder = commonFolder(area.operations.map((operation) => operation.file));
  const lines = [`# ${area.name}: ${area.operations.length} operation${area.operations.length === 1 ? "" : "s"}`];
  if (area.writes.length > 0) lines.push(`writes: ${area.writes.join(", ")}`);
  for (const helper of area.shared) {
    lines.push(`shared helper ${helper.name} writes ${helper.writes.join(", ")} (not repeated on each line)`);
  }
  if (folder) lines.push(`files are under ${folder}`);
  lines.push("", ...area.operations.map((operation) => operationLine(operation, folder, declared, ui)), "");

  lines.push('Details: devmap trace "<first column>" (MCP: devmap_trace).');
  if (area.operations.some(lacksCheck)) {
    lines.push('"no check found" does not mean public.');
  }
  if (area.operations.some((operation) => operation.gaps.length > 0)) {
    lines.push('"partial" means something was not followed; the trace says what.');
  }
  if (hasNotes) lines.push("Project-wide checks are not shown here: see operations.notes in .devmap/index.json.");
  return `${lines.join("\n")}\n`;
}

function operationLine(operation: Operation, folder: string, declared: string[], ui?: UiGraph): string {
  const serverAction = operation.kind === "action" && !operation.method;
  const location = operation.file.slice(folder.length);
  const writes = modelsOf(operation.data, "write", declared);
  // A layout loads for every page under it; the trace shows those reads, the page line would only repeat them.
  const own = operation.kind === "page" ? operation.data.filter((access) => !access.via?.startsWith("layout ")) : operation.data;
  const reads = modelsOf(own, "read", declared).filter((model) => !writes.includes(model));
  const checks = [...new Set(operation.guards.map((guard) => guard.name))];

  const parts = ui && operation.kind === "page"
    ? componentTree(ui, operation.path).map((node) => node.file.slice(node.file.lastIndexOf("/") + 1).split(".")[0]!)
    : [];

  return [
    `- ${serverAction ? `action ${operation.path}` : operation.id}`,
    operation.line ? `${location}:${operation.line}` : location,
    checks.length > 0 ? `access ${capped(checks, NAME_LIMIT)}` : answersRequests(operation) ? "no check found" : undefined,
    ...(writes.length > 0 ? [`writes ${capped(writes, MODEL_LIMIT)}`] : []),
    ...(reads.length > 0 ? [`reads ${capped(reads, MODEL_LIMIT)}`] : []),
    ...(operation.uses?.length ? [`calls ${capped(operation.uses, NAME_LIMIT)}`] : []),
    ...(parts.length > 0 ? [`components ${capped(parts, MODEL_LIMIT)}`] : []),
    ...(operation.gaps.length > 0 ? ["partial"] : [])
  ].filter(Boolean).join(" | ");
}

function capped(values: string[], limit: number): string {
  const shown = values.slice(0, limit).join(", ");
  return values.length > limit ? `${shown} +${values.length - limit}` : shown;
}

/** The folder every file is in, with its trailing slash; empty when there is none. */
function commonFolder(files: string[]): string {
  const [first, ...rest] = files.map((file) => file.split("/").slice(0, -1));
  let length = first.length;
  for (const folders of rest) {
    let shared = 0;
    while (shared < length && folders[shared] === first[shared]) shared += 1;
    length = shared;
  }
  return length > 0 ? `${first.slice(0, length).join("/")}/` : "";
}

/** File names that are safe everywhere and unique even where case is ignored. */
function assignIds(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, ID_LIMIT)
      .replace(/^-|-$/g, "") || "area";
    const base = RESERVED_NAME.test(slug) ? `${slug}-area` : slug;
    let id = base;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
    taken.add(id);
    return id;
  });
}

/** A link here would send the deletes and writes below outside `.devmap/`. */
async function replaceSymlinkWithDirectory(directory: string): Promise<void> {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (info?.isSymbolicLink()) await rm(directory, { force: true });
}

async function removeStaleAreaFiles(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => unlink(join(directory, entry.name))));
}
