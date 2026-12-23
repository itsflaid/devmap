import type { FieldInfo } from "../analysis/extractors/types.js";
import { RAW_SQL } from "./dataAccess.js";
import { usesHelper, type ModelSummary, type ModelUsage, type ModelUse } from "./query.js";
import { componentTree, pageModules, type UiFile } from "./ui.js";
import { answersRequests, type DataAccess, type Operation, type OperationMap, type SharedHelper } from "./types.js";

/** Compact text for terminals and agents: one fact per line, empty lines left out. */

const LABEL_WIDTH = 9;
const DATA_LIMIT = 12;
const LIST_LIMIT = 6;
const TREE_LIMIT = 40;

export function formatOperations(map: OperationMap, operations: Operation[]): string {
  const cards = operations.map((operation) => formatCard(operation, map.ui));
  const helpers = map.shared.filter((helper) =>
    operations.some((operation) => usesHelper(operation, helper)));
  return [
    ...cards,
    ...(helpers.length > 0 ? [formatHelpers(helpers)] : []),
    ...(map.notes.length > 0 ? [map.notes.map((note) => `note: ${note}`).join("\n")] : [])
  ].join("\n\n");
}

export function formatCard(operation: Operation, ui?: OperationMap["ui"]): string {
  const lines = [operation.id];
  const add = (label: string, values: string[]) => {
    values.forEach((value, index) => {
      lines.push(`  ${(index === 0 ? label : "").padEnd(LABEL_WIDTH)}${value}`);
    });
  };
  const inline = (label: string, values: string[], limit = LIST_LIMIT) => {
    if (values.length > 0) add(label, [capped(values, limit).join(", ")]);
  };

  add("file", [operation.line ? `${operation.file}:${operation.line}` : operation.file]);
  inline("wrapped", operation.wrappers);
  if (operation.guards.length > 0 || answersRequests(operation)) add("access", operation.guards.length === 0 ? ["no check found"] : operation.guards.map((guard) => {
    const from = guard.file && guard.file !== operation.file ? ` (${guard.file})` : "";
    const answers = guard.errors.length > 0 ? ` -> ${guard.errors.join(", ")}` : "";
    return `${guard.name}${from}${answers}`;
  }));
  for (const kind of ["read", "write"] as const) {
    const accesses = operation.data.filter((access) => access.access === kind);
    add(`${kind}s`, capped(accesses.map((access) => accessLine(access, operation.file)), DATA_LIMIT));
  }
  inline("calls", operation.calls.map((call) =>
    call.file === operation.file ? call.name : `${call.name} (${call.file})`));
  inline("errors", operation.errors, 12);
  inline("used by", operation.callers);
  inline("screens", operation.screens, 12);
  inline("uses api", operation.uses ?? [], 12);
  if (ui && operation.kind === "page") {
    add("uses", capped(componentTree(ui, operation.path)
      .map((node) => `${"  ".repeat(node.depth - 1)}${node.file}`), TREE_LIMIT));
    inline("modules", pageModules(ui, operation.path), 12);
  }
  add("partial", operation.gaps);

  return lines.join("\n");
}

export function formatUiFile(info: UiFile, calls: string[]): string {
  const lines = [info.file];
  const add = (label: string, values: string[]) => {
    capped(values, 15).forEach((value, index) => {
      lines.push(`  ${(index === 0 ? label : "").padEnd(LABEL_WIDTH + 1)}${value}`);
    });
  };
  add("pages", info.pages);
  add("used by", info.usedBy);
  add("imports", info.imports);
  add("calls api", calls);
  return lines.join("\n");
}

export function formatModels(summaries: ModelSummary[]): string {
  if (summaries.length === 0) return "No data access was found.";
  const width = Math.max(...summaries.map((summary) => summary.model.length)) + 2;
  return summaries.map((summary) => summary.reads + summary.writes === 0
    ? `${summary.model.padEnd(width)}no access found`
    : `${summary.model.padEnd(width)}${plural(summary.writes, "write")}, ${plural(summary.reads, "read")}`
      + ` in ${plural(summary.operations, "operation")}`
  ).join("\n");
}

export function formatModelUsage(
  usage: ModelUsage,
  fields: FieldInfo[] = [],
  limit = 40,
  only?: "read" | "write"
): string {
  const lines = [usage.model];
  if (fields.length > 0) {
    lines.push(`  fields   ${fields.map((field) => `${field.name}:${field.type}${field.isList ? "[]" : ""}`).join(", ")}`);
  }
  const section = (label: string, uses: ModelUse[]) => {
    if (uses.length === 0) {
      lines.push(`  ${label.padEnd(LABEL_WIDTH)}none found in operations`);
      return;
    }
    lines.push(`  ${label} (${uses.length})`);
    for (const line of capped(uses.map((use) =>
      `${use.operation}  ${use.access.operation}${filterText(use.access)}  ${use.access.file}:${use.access.line}${
        use.access.via ? ` via ${use.access.via}` : ""}`), limit)) {
      lines.push(`    ${line}`);
    }
  };
  if (only !== "read") section("writes", usage.writes);
  if (only !== "write") section("reads", usage.reads);
  if (usage.shared.length > 0) {
    lines.push("  shared helpers");
    for (const { helper, access } of usage.shared) {
      lines.push(`    ${helper.name} (used by ${helper.usedBy} operations)  ${access.operation}${filterText(access)}  ${access.file}:${access.line}`);
    }
  }
  return lines.join("\n");
}

function formatHelpers(helpers: SharedHelper[]): string {
  return [
    "shared helpers (their data access is not repeated in each card)",
    ...helpers.map((helper) => {
      const data = capped(helper.data.map((access) =>
        `${accessName(access)}${filterText(access)}`), LIST_LIMIT);
      return `  ${helper.name} (${helper.file}), used by ${helper.usedBy}: ${data.join(", ")}`;
    })
  ].join("\n");
}

function accessLine(access: DataAccess, home: string): string {
  const location = access.file === home ? `:${access.line}` : `${access.file}:${access.line}`;
  const via = access.via ? ` via ${access.via}` : "";
  return `${accessName(access)}${filterText(access)}  ${location}${via}`;
}

function accessName(access: DataAccess): string {
  return access.model === RAW_SQL ? `raw SQL ${access.operation}` : `${access.model}.${access.operation}`;
}

function filterText(access: DataAccess): string {
  const keys = [...(access.filter ?? []), ...(access.dynamicFilter ? ["dynamic"] : [])];
  if (keys.length > 0) return ` [where ${keys.join(", ")}]`;
  return access.filter ? " [no where]" : "";
}

function capped(values: string[], limit: number): string[] {
  return values.length > limit ? [...values.slice(0, limit), `+${values.length - limit} more`] : values;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
