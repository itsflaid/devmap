import { answersRequests, uncheckedCount, type Operation } from "../analyzers/operations/index.js";
import { declaredModels, modelsOf, summarizeAreas, type AreaSummary } from "../analyzers/operations/query.js";
import type { ProjectMap } from "../analyzers/pipeline/index.js";
import { renderArea } from "../cache/areaFiles.js";
import { compareText } from "../utils/compare.js";
import { buildMapMarkdown, renderFlatList, renderMermaid, type MermaidEdge } from "../utils/mapRenderer.js";

/** The map of what a project does, drawn from the operation map. */

type View = { markdown: string; mermaid: string };

const AREA_DIAGRAM_LIMIT = 40;
const MODELS_PER_AREA = 6;
const TOP_MODELS = 10;
const FILE_LIMIT = 15;

export function hasAreas(snapshot: ProjectMap): boolean {
  return (snapshot.operations?.operations ?? []).some((operation) => operation.area !== undefined);
}

export function areaSummaries(snapshot: ProjectMap): AreaSummary[] {
  return snapshot.operations ? summarizeAreas(snapshot.operations, declaredModels(snapshot.entityGraph)) : [];
}

/** An area by its name, or by the name with `/` written as `-`, ignoring case. */
export function findArea(snapshot: ProjectMap, target: string, loose = true): AreaSummary | undefined {
  const wanted = target.trim().toLowerCase();
  const areas = areaSummaries(snapshot);
  const same = (name: string) => name.toLowerCase() === wanted || name.toLowerCase().replace(/\//g, "-") === wanted;
  const exact = areas.find((area) => same(area.name));
  if (exact || !loose) return exact;
  // `collection` for an area the code spells `collections`, when only one fits.
  const stem = (name: string) => name.toLowerCase().replace(/\//g, "-").replace(/(?<=[^s])s$/, "");
  const close = areas.filter((area) => stem(area.name) === stem(wanted));
  return close.length === 1 ? close[0] : undefined;
}

export function buildAreaOverview(snapshot: ProjectMap): View {
  const areas = areaSummaries(snapshot);
  const declared = declaredModels(snapshot.entityGraph);
  const operations = snapshot.operations?.operations ?? [];

  const rows = areas.map((area) => [
    area.name,
    String(area.operations.length),
    area.writes.length > 0 ? cap(area.writes, MODELS_PER_AREA) : "-",
    String(uncheckedCount(area.operations) ?? "-")
  ]);
  const table = renderTable(["area", "operations", "writes", "no check found"], rows);

  const written = modelsOf(operations.flatMap((operation) => operation.data), "write", declared);
  const sections = [
    { heading: `Areas (${areas.length}, ${operations.length} operations)`, body: `\`\`\`text\n${table}\n\`\`\`` },
    { heading: "Most written models", body: renderFlatList(written.slice(0, TOP_MODELS)) }
  ];
  if (snapshot.entryPoints.length > 0) {
    sections.push({ heading: "Entry points", body: renderFlatList(snapshot.entryPoints, { cap: FILE_LIMIT }) });
  }
  const notes = snapshot.operations?.notes ?? [];
  if (notes.length > 0) {
    sections.push({ heading: "Checks that are not followed", body: renderFlatList(notes) });
  }
  sections.push({
    heading: "Reading this",
    body: (operations.some(answersRequests)
      ? '"no check found" counts operations with no access check DevMap could follow. It does not mean they are public.\n'
      : "")
      + `${(snapshot.operations?.limits ?? []).map((limit) => `${limit}\n`).join("")}`
      + 'Open one area with `devmap map <area>`, one operation with `devmap trace "<method and path>"`.'
  });

  const mermaid = renderMermaid(areaModelEdges(areas));
  return { markdown: buildMapMarkdown({ title: "Project", sections, mermaid }), mermaid };
}

export function buildAreaMap(snapshot: ProjectMap, area: AreaSummary): View {
  const declared = declaredModels(snapshot.entityGraph);
  const filesByUse = new Map<string, number>();
  for (const operation of area.operations) {
    for (const file of operation.files ?? []) filesByUse.set(file, (filesByUse.get(file) ?? 0) + 1);
  }
  const files = [...filesByUse]
    .filter(([, count]) => count * 2 > area.operations.length || area.operations.length === 1)
    .sort(([left, leftCount], [right, rightCount]) => rightCount - leftCount || compareText(left, right))
    .map(([file, count]) => `${file} (${count} of ${area.operations.length})`);

  const sections = [{
    heading: `${area.name}: ${area.operations.length} operation${area.operations.length === 1 ? "" : "s"}`,
    body: renderArea(area, declared, false).split("\n").slice(1).join("\n").trim()
  }];
  if (files.length > 0) {
    sections.push({ heading: "Files most of its operations go through", body: renderFlatList(files, { cap: FILE_LIMIT }) });
  }

  const mermaid = renderMermaid(areaOperationEdges(area, declared));
  return { markdown: buildMapMarkdown({ title: `Area ${area.name}`, sections, mermaid }), mermaid };
}

/** Operations whose code was read from this file, for the section of a file map. */
export function operationsReadingFile(snapshot: ProjectMap, path: string): Operation[] {
  return (snapshot.operations?.operations ?? []).filter((operation) => operation.files?.includes(path));
}

export function operationsSection(operations: Operation[]): { heading: string; body: string } {
  const lines = operations.map((operation) =>
    operation.kind === "action" && !operation.method ? `action ${operation.path} (${operation.area ?? "other"})` : `${operation.id} (${operation.area ?? "other"})`);
  return { heading: `Operations that read this file (${operations.length})`, body: renderFlatList(lines, { cap: FILE_LIMIT }) };
}

function areaModelEdges(areas: AreaSummary[]): MermaidEdge[] {
  return areas
    .filter((area) => area.writes.length > 0)
    .slice(0, AREA_DIAGRAM_LIMIT)
    .flatMap((area) => area.writes.slice(0, MODELS_PER_AREA).map((model) => ({ from: area.name, to: model })));
}

function areaOperationEdges(area: AreaSummary, declared: string[]): MermaidEdge[] {
  return area.operations.flatMap((operation) =>
    [...modelsOf(operation.data, "write", declared), ...modelsOf(operation.data, "read", declared)]
      .slice(0, MODELS_PER_AREA)
      .map((model) => ({ from: operation.id, to: model })));
}

function cap(values: string[], limit: number): string {
  const shown = values.slice(0, limit).join(", ");
  return values.length > limit ? `${shown} +${values.length - limit}` : shown;
}

function renderTable(header: string[], rows: string[][]): string {
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column].length)));
  const line = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd();
  return [line(header), ...rows.map(line)].join("\n");
}
