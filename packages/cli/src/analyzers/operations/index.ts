import type { ScannedFile } from "../analysis/index.js";
import type { RouteInfo } from "../detectors/index.js";
import { isArchitectureSource, type FileGraph, type ImportResolver } from "../graph/index.js";
import { compareText } from "../../utils/compare.js";
import { assignAreas } from "./areas.js";
import { linkCallers } from "./callers.js";
import { collectDataModels, type PrismaRelation } from "./dataAccess.js";
import { exportedMethods, resolveEndpoint } from "./endpoints.js";
import { findCommands, findExports } from "./fallback.js";
import { createFactCollector, type FactCollector, type FoundAccess } from "./facts.js";
import type { Resolved } from "./handlers.js";
import { resolvePage } from "./pages.js";
import { isProcedureRoute, resolveProcedure } from "./procedures.js";
import { findServerActions } from "./serverActions.js";
import { createSourceProgram } from "./sourceProgram.js";
import { buildUiGraph } from "./ui.js";
import type {
  DataAccess, Guard, Operation, OperationKind, OperationMap, ProjectCall, SharedHelper
} from "./types.js";

export type { DataAccess, Guard, Operation, OperationKind, OperationMap, ProjectCall, SharedHelper } from "./types.js";
export { answersRequests, lacksCheck, uncheckedCount } from "./types.js";

export type OperationInput = {
  files: ScannedFile[];
  routes: RouteInfo[];
  graph: FileGraph;
  resolve: ImportResolver;
  prismaModels: string[];
  prismaRelations?: PrismaRelation[];
  /** The files a package publishes as its root; a library's public functions are read from them. */
  libraryEntries?: string[];
};

type Draft = {
  kind: OperationKind;
  method?: string;
  path: string;
  resolved: Resolved;
};

// A helper counts as shared when this many operations, and this share of them, use it.
const SHARED_MINIMUM = 5;
const SHARED_SHARE = 0.4;

export function buildOperationMap(input: OperationInput): OperationMap {
  const { files, routes, graph, resolve } = input;
  // Tests and samples never answer requests, and leaving them out halves the parse on some projects.
  const program = createSourceProgram(files.filter((file) => isArchitectureSource(file.path)), resolve);
  const collect = createFactCollector(program, collectDataModels(program, input.prismaModels, input.prismaRelations));

  const pagesPerFile = new Map<string, number>();
  for (const route of routes) {
    if (route.kind === "page") pagesPerFile.set(route.file, (pagesPerFile.get(route.file) ?? 0) + 1);
  }

  const drafts: Draft[] = [];
  const anchors = new Map<string, string[]>();
  const serverFiles = new Set<string>();

  for (const route of routes) {
    if (isProcedureRoute(route)) {
      serverFiles.add(route.file);
      drafts.push({ kind: "procedure", method: route.methods![0], path: route.path, resolved: resolveProcedure(route, program) });
    } else if (route.kind === "page") {
      const page = resolvePage(route, program, pagesPerFile.get(route.file)! > 1);
      drafts.push({ kind: "page", path: route.path, resolved: page.page });
      for (const file of page.anchors) {
        anchors.set(file, [...new Set([...(anchors.get(file) ?? []), route.path])]);
      }
      for (const action of page.actions) {
        drafts.push({ kind: "action", method: "POST", path: action.path, resolved: action.resolved });
      }
    } else {
      // A `USE` entry marks a mount whose router could not be read.
      const methods = route.methods?.filter((method) => method !== "USE");
      if (route.methods?.length && methods?.length === 0) continue;
      serverFiles.add(route.file);
      if (route.handler) serverFiles.add(route.handler);
      const named = methods?.length ? methods : exportedMethods(route, program);
      for (const method of named.length > 0 ? named : [undefined]) {
        const resolved = resolveEndpoint(route, method, program);
        serverFiles.add(resolved.file);
        drafts.push({ kind: "endpoint", ...(method ? { method } : {}), path: route.path, resolved });
      }
    }
  }

  const actionDrafts = new Map<Draft, ReturnType<typeof findServerActions>[number]>();
  for (const action of findServerActions(program)) {
    const draft: Draft = { kind: "action", path: action.name, resolved: action.resolved };
    actionDrafts.set(draft, action);
    drafts.push(draft);
  }

  // A CLI lists its commands whatever else the repository holds; a library's exported
  // functions are listed only when nothing else was found, since any module exports something.
  const limits: string[] = [];
  const commands = findCommands(program);
  for (const command of commands.found) {
    drafts.push({ kind: "command", path: command.name, resolved: command.resolved });
  }
  limits.push(...commands.limits);
  if (drafts.length === 0) {
    const exports = findExports(program, input.libraryEntries ?? []);
    for (const exported of exports.found) {
      drafts.push({ kind: "export", path: exported.name, resolved: exported.resolved });
    }
    limits.push(...exports.limits);
  }

  const built = new Map<Draft, Operation>();
  const ids = new Set<string>();
  for (const draft of sortDrafts(drafts)) {
    const operation = describe(draft, collect);
    if (ids.has(operation.id)) operation.id = `${operation.id} (${operation.file})`;
    if (ids.has(operation.id)) continue;
    ids.add(operation.id);
    built.set(draft, operation);
  }
  const operations = [...built.values()];

  const actions = new Map(
    [...actionDrafts].flatMap(([draft, action]) => {
      const operation = built.get(draft);
      return operation ? [[action.declaration, operation] as const] : [];
    })
  );
  const imports = linkCallers({ operations, program, graph, resolve, actions, anchors, serverFiles });
  for (const operation of operations) {
    operation.callers.sort(compareText);
    operation.screens.sort(compareScreens);
    operation.uses?.sort(compareText);
  }

  const shared = foldSharedHelpers(operations);
  assignAreas(operations);
  const ui = buildUiGraph(anchors, imports, files.map((file) => file.path));
  return {
    operations,
    shared,
    notes: projectNotes(files),
    ...(limits.length > 0 ? { limits } : {}),
    ...(ui ? { ui } : {})
  };
}

function describe(draft: Draft, collect: FactCollector): Operation {
  const { resolved, kind, method, path } = draft;
  const operation: Operation = {
    id: kind === "command" || kind === "export"
      ? `${kind} ${path}`
      : kind === "action" && !method ? `action ${path} (${resolved.file})` : `${method ?? (kind === "page" ? "PAGE" : "ANY")} ${path}`,
    kind,
    ...(method ? { method } : {}),
    path,
    file: resolved.file,
    ...(resolved.line ? { line: resolved.line } : {}),
    wrappers: resolved.wrappers,
    guards: [],
    calls: [],
    data: [],
    errors: [],
    callers: [],
    screens: [],
    files: [resolved.file],
    gaps: [...resolved.gaps]
  };

  try {
    const facts = collect(resolved.entries, { followJsx: kind === "page", home: resolved.file });
    // What wraps the handler runs first, so it is listed first.
    const outer = (guard: Guard) => Number(!resolved.wrappers.includes(guard.name));
    operation.guards = facts.guards.sort((left, right) => outer(left) - outer(right));
    for (const declared of resolved.guards ?? []) {
      if (!operation.guards.some((guard) => guard.name === declared.name)) operation.guards.push(declared);
    }
    operation.calls = uniqueCalls(facts.calls);
    operation.files = [...new Set([operation.file, ...facts.files])].sort(compareText);
    operation.data = facts.data;
    operation.errors = facts.errors;
    operation.gaps = [...new Set([...operation.gaps, ...facts.gaps])];
  } catch {
    // One handler the checker cannot walk must not cost the rest of the map.
    operation.gaps.push("analysis failed for this handler");
  }
  return operation;
}

/** One entry per name and file: two same-named functions of a file read as one. */
function uniqueCalls(calls: ProjectCall[]): ProjectCall[] {
  const unique = new Map<string, ProjectCall>();
  for (const { name, file, line } of calls) {
    const key = `${name} ${file}`;
    const known = unique.get(key);
    if (!known) unique.set(key, { name, file, ...(line === undefined ? {} : { line }) });
    else if (line !== undefined && (known.line === undefined || line < known.line)) known.line = line;
  }
  return [...unique.values()];
}

function sortDrafts(drafts: Draft[]): Draft[] {
  return drafts.sort((left, right) =>
    compareText(left.path, right.path)
    || compareText(left.method ?? "", right.method ?? "")
    || compareText(left.resolved.file, right.resolved.file));
}

function compareScreens(left: string, right: string): number {
  return Number(left.startsWith("+")) - Number(right.startsWith("+")) || compareText(left, right);
}

/** Moves the data access of widely used helpers out of the cards that use them. */
function foldSharedHelpers(operations: Operation[]): SharedHelper[] {
  type Usage = { name: string; file: string; users: Set<Operation>; data: Map<string, DataAccess> };
  const usage = new Map<string, Usage>();

  for (const operation of operations) {
    for (const access of operation.data as FoundAccess[]) {
      const { viaKey, via, ...rest } = access;
      if (!viaKey || !via) continue;
      const helper = usage.get(viaKey)
        ?? { name: via, file: viaKey.slice(0, viaKey.lastIndexOf(":")), users: new Set(), data: new Map() };
      helper.users.add(operation);
      helper.data.set(`${rest.file}:${rest.line}:${rest.model}:${rest.operation}`, rest);
      usage.set(viaKey, helper);
    }
  }

  const threshold = Math.max(SHARED_MINIMUM, Math.ceil(operations.length * SHARED_SHARE));
  const shared = new Map([...usage].filter(([, helper]) => helper.users.size >= threshold));

  for (const operation of operations) {
    operation.data = (operation.data as FoundAccess[])
      .filter((access) => !access.viaKey || !shared.has(access.viaKey))
      .map(({ viaKey: _viaKey, ...access }) => access);
  }

  return [...shared.values()]
    .map((helper) => ({
      name: helper.name,
      file: helper.file,
      usedBy: helper.users.size,
      data: [...helper.data.values()]
    }))
    .sort((left, right) => compareText(left.name, right.name) || compareText(left.file, right.file));
}

/** Checks that apply to many requests and are not followed per operation. */
function projectNotes(files: ScannedFile[]): string[] {
  const sources = files.filter((file) => isArchitectureSource(file.path));
  // Next only runs the one beside `next.config`, optionally under `src/`.
  const apps = sources.flatMap((file) => {
    const match = /^((?:.*\/)?)next\.config\.[cm]?[jt]s$/.exec(file.path);
    return match ? [match[1]] : [];
  });
  const places = new Set((apps.length > 0 ? apps : [""]).flatMap((app) =>
    ["middleware", "proxy"].flatMap((name) =>
      ["ts", "js"].flatMap((extension) => [`${app}${name}.${extension}`, `${app}src/${name}.${extension}`]))));
  const middleware = sources.filter((file) =>
    places.has(file.path) && /\bNextRequest\b|next\/server|\bmatcher\b/.test(file.content));
  const hooks = sources.filter((file) =>
    /(?:^|\/)src\/hooks\.server\.[jt]s$/.test(file.path) && /\bhandle\b/.test(file.content));
  // Code that only mentions these names, such as this file, is not a Nest module.
  const nest = sources.filter((file) => /\bfrom\s*["']@nestjs\/(?:common|core)["']/.test(file.content));
  const globalGuards = nest.filter((file) => /\bprovide\s*:\s*APP_GUARD\b/.test(file.content));
  const consumers = nest.filter((file) =>
    file.content.includes("MiddlewareConsumer") && file.content.includes(".forRoutes("));

  return [
    ...middleware.map((file) => `${file.path} runs before matching requests; its checks are not in the cards.`),
    ...hooks.map((file) => `${file.path} runs before every request; its checks are not in the cards.`),
    ...globalGuards.map((file) => `${file.path} registers a global guard; it is not in the cards.`),
    ...consumers.map((file) => `${file.path} applies middleware to some routes; it is not in the cards.`)
  ].sort(compareText);
}
