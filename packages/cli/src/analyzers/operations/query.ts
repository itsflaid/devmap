import { compareText } from "../../utils/compare.js";
import { OTHER_AREA } from "./areas.js";
import { RAW_SQL } from "./dataAccess.js";
import type { DataAccess, Operation, OperationMap, SharedHelper } from "./types.js";

/** Lookups over a stored operation map: by operation, and by data model. */

/** `/users/:id`, `/users/[id]` and `/users/{id}` are the same route. */
function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\[\[?\.\.\.[^\]]*\]?\]|\[[^\]]*\]|\{[^}]*\}|:[a-z0-9_]+/g, ":")
    .replace(/(?<=.)\/+(?=$| )/g, "");
}

/**
 * Operations a target names, using the first kind of match that finds any: id,
 * path, file that declares it, text inside id or path, then a calling file.
 */
export function findOperations(map: OperationMap, target: string): Operation[] {
  const query = normalize(target);
  if (query === "") return [];
  const file = target.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const namesFile = (path: string) => path.toLowerCase() === file || path.toLowerCase().endsWith(`/${file}`);

  const tiers: Array<(operation: Operation) => boolean> = [
    (operation) => normalize(operation.id) === query,
    (operation) => normalize(operation.path) === query,
    (operation) => namesFile(operation.file),
    (operation) => normalize(operation.id).includes(query),
    (operation) => operation.callers.some(namesFile)
  ];
  for (const matches of tiers) {
    const found = map.operations.filter(matches);
    if (found.length > 0) return found;
  }
  return [];
}

export type ModelSummary = { model: string; reads: number; writes: number; operations: number };

export type ModelUse = { operation: string; access: DataAccess };

export type ModelUsage = {
  model: string;
  writes: ModelUse[];
  reads: ModelUse[];
  shared: Array<{ helper: SharedHelper; access: DataAccess }>;
};

/** Every model the map touches, plus declared ones nothing was seen to touch. */
export function summarizeModels(map: OperationMap, declared: string[] = []): ModelSummary[] {
  const models = new Map<string, { reads: number; writes: number; operations: Set<string> }>();
  const entry = (model: string) => {
    let value = models.get(model);
    if (!value) {
      value = { reads: 0, writes: 0, operations: new Set() };
      models.set(model, value);
    }
    return value;
  };
  const count = (access: DataAccess, operation?: string) => {
    const value = entry(modelName(access.model, declared));
    value[access.access === "read" ? "reads" : "writes"] += 1;
    if (operation) value.operations.add(operation);
  };

  for (const name of declared) entry(name);
  for (const operation of map.operations) {
    for (const access of operation.data) count(access, operation.id);
  }
  for (const helper of map.shared) {
    for (const access of helper.data) count(access);
  }

  return [...models]
    .map(([model, value]) => ({
      model,
      reads: value.reads,
      writes: value.writes,
      operations: value.operations.size
    }))
    .sort((left, right) => compareText(left.model, right.model));
}

export type AreaSummary = {
  name: string;
  operations: Operation[];
  /** Models its operations write, shared helpers included; most written first. */
  writes: string[];
  /** Shared helpers its operations go through that write something. */
  shared: Array<{ name: string; writes: string[] }>;
};

/** The areas of a map, largest first and `other` last. Older snapshots have none. */
export function summarizeAreas(map: OperationMap, declared: string[] = []): AreaSummary[] {
  const areas = new Map<string, Operation[]>();
  for (const operation of map.operations) {
    if (!operation.area) continue;
    const members = areas.get(operation.area);
    if (members) members.push(operation);
    else areas.set(operation.area, [operation]);
  }

  return [...areas]
    .map(([name, operations]) => {
      const helpers = map.shared.filter((helper) =>
        operations.some((operation) => usesHelper(operation, helper)));
      return {
        name,
        operations,
        writes: modelsOf(
          [...operations.flatMap((operation) => operation.data), ...helpers.flatMap((helper) => helper.data)],
          "write",
          declared
        ),
        shared: helpers
          .map((helper) => ({ name: helper.name, writes: modelsOf(helper.data, "write", declared) }))
          .filter((helper) => helper.writes.length > 0)
      };
    })
    .sort((left, right) =>
      Number(left.name === OTHER_AREA) - Number(right.name === OTHER_AREA)
      || right.operations.length - left.operations.length
      || compareText(left.name, right.name));
}

/** Model names with one kind of access, the most frequent first. */
export function modelsOf(data: DataAccess[], kind: DataAccess["access"], declared: string[] = []): string[] {
  const counts = new Map<string, number>();
  for (const access of data) {
    if (access.access !== kind) continue;
    const name = access.model === RAW_SQL ? "raw SQL" : modelName(access.model, declared);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .sort(([left, leftCount], [right, rightCount]) => rightCount - leftCount || compareText(left, right))
    .map(([name]) => name);
}

export function usesHelper(operation: Operation, helper: SharedHelper): boolean {
  // A wrapper is written with its arguments: `withWorkspace({ ... })`.
  const named = (name: string) => name === helper.name || name.startsWith(`${helper.name}(`);
  const same = (call: { name: string; file?: string }) => named(call.name) && call.file === helper.file;
  return operation.calls.some(same) || operation.guards.some(same) || operation.wrappers.some(named);
}

/** Models the code declares. Entities guessed from route names do not count. */
export function declaredModels(entities: { source?: string; entityNames: string[] } | undefined): string[] {
  return entities && entities.source !== "route-hint" ? entities.entityNames : [];
}

/** A Drizzle table `users` and an entity `Users` are one model. */
function modelName(name: string, declared: string[]): string {
  return declared.find((candidate) => candidate.toLowerCase() === name.toLowerCase()) ?? name;
}

export function resolveModel(map: OperationMap, name: string, declared: string[] = []): string | undefined {
  const wanted = name.trim().toLowerCase();
  const names = summarizeModels(map, declared).map((summary) => summary.model);
  return names.find((candidate) => candidate.toLowerCase() === wanted)
    ?? names.find((candidate) => candidate.toLowerCase() === wanted.replace(/s$/, ""))
    ?? names.find((candidate) => candidate.toLowerCase() === `${wanted}s`);
}

export function modelUsage(map: OperationMap, model: string): ModelUsage {
  const matches = (access: DataAccess) => access.model.toLowerCase() === model.toLowerCase();
  const uses = map.operations.flatMap((operation) =>
    operation.data.filter(matches).map((access) => ({ operation: operation.id, access })));

  return {
    model,
    writes: uses.filter((use) => use.access.access === "write"),
    reads: uses.filter((use) => use.access.access === "read"),
    shared: map.shared.flatMap((helper) => helper.data.filter(matches).map((access) => ({ helper, access })))
  };
}
