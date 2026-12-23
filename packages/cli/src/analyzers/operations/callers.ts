import { posix } from "node:path";
import { ts } from "ts-morph";
import { walk } from "../detectors/astUtils.js";
import { buildReverseGraph, isArchitectureSource, type FileGraph, type ImportResolver } from "../graph/index.js";
import { findClientCalls, matchRoute, type HttpCall } from "./clientCalls.js";
import { isBrowserModule, isServerModule } from "./directives.js";
import { declarationsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";
import type { Operation } from "./types.js";

/** Who calls each operation, and which pages that call is reached from. */

const MAX_DEPTH = 6;
const MAX_SCREENS = 12;
const LAYOUT_FILE = /(?:^|\/)(?:layout\.[jt]sx?|\+layout\.svelte|layouts\/.*\.vue)$/;
const GENERATED = /\.(?:gen|generated)\.[cm]?[jt]sx?$/;
const NOT_A_CALLER = /(?:^|\/)(?:middleware|proxy)\.[jt]s$|\.config\.[cm]?[jt]s$/;

export type LinkInput = {
  operations: Operation[];
  program: SourceProgram;
  graph: FileGraph;
  resolve: ImportResolver;
  /** Server action operations by the declaration that implements them. */
  actions: Map<ts.Node, Operation>;
  /** Page paths by the file that renders them. */
  anchors: Map<string, string[]>;
  /** Files that answer requests; their strings are routes, not calls. */
  serverFiles: Set<string>;
};

/** Returns the import graph it walked, with barrels resolved. */
export function linkCallers(input: LinkInput): FileGraph {
  const { operations, program, graph, actions, anchors, serverFiles } = input;
  const callers = new Map<Operation, Set<string>>();
  const add = (operation: Operation, file: string) => {
    const files = callers.get(operation) ?? new Set<string>();
    callers.set(operation, files.add(file));
  };
  // Callers that make a request, as opposed to only writing the address down.
  const requests = new Map<Operation, Set<string>>();

  const paths = program.paths.filter((path) =>
    isArchitectureSource(path) && !serverFiles.has(path) && !NOT_A_CALLER.test(path));
  const calls = findClientCalls(program, paths);

  const endpoints = operations.filter((operation) => operation.kind === "endpoint");
  for (const call of calls.http) {
    for (const operation of endpointsFor(call, endpoints)) {
      // A contract generated beside a route names its own path.
      if (call.literal && GENERATED.test(call.file)
        && posix.dirname(call.file) === posix.dirname(operation.file)) continue;
      add(operation, call.file);
      if (!call.linkOnly) requests.set(operation, (requests.get(operation) ?? new Set()).add(call.file));
    }
  }

  const procedures = new Map(operations
    .filter((operation) => operation.kind === "procedure")
    .map((operation) => [operation.path.slice("/trpc/".length), operation]));
  if (procedures.size > 0) {
    for (const call of calls.procedures) {
      for (let start = 0; start <= call.chain.length - 2; start++) {
        const operation = procedures.get(call.chain.slice(start).join("."));
        if (operation) {
          add(operation, call.file);
          break;
        }
      }
    }
  }

  if (actions.size > 0) linkActions(program, paths, actions, add);

  // A form action is posted by the page it belongs to.
  for (const operation of operations) {
    if (operation.kind !== "action" || !operation.path.includes("?/")) continue;
    const page = operation.path.slice(0, operation.path.indexOf("?/"));
    for (const [file, pages] of anchors) {
      if (pages.includes(page)) add(operation, file);
    }
  }

  const imports = declaringImports(program, graph, input.resolve);
  const reverse = buildReverseGraph(imports);
  const browserFiles = new Map<string, boolean>();
  const browser = (file: string) => {
    let known = browserFiles.get(file);
    if (known === undefined) {
      known = isBrowserModule(program.get(file), file);
      browserFiles.set(file, known);
    }
    return known;
  };
  const server = (file: string) => isServerModule(program.get(file));
  const uses = new Map<string, Set<string>>();
  for (const [operation, files] of callers) {
    operation.callers = [...files];
    // An address outside a request leads to a page only where the browser reads it.
    const starts = operation.kind !== "endpoint" ? operation.callers : operation.callers.filter((file) =>
      requests.get(operation)?.has(file) || anchors.has(file) || browser(file));
    const screens = screensOf(starts, reverse, anchors, { browser, server });
    for (const screen of screens) {
      uses.set(screen, (uses.get(screen) ?? new Set<string>()).add(operation.id));
    }
    operation.screens = screens.length > MAX_SCREENS
      ? [...screens.slice(0, MAX_SCREENS), `+${screens.length - MAX_SCREENS} more`]
      : screens;
  }

  for (const operation of operations) {
    const called = operation.kind === "page" ? uses.get(operation.path) : undefined;
    if (called) operation.uses = [...called];
  }
  return imports;
}

function endpointsFor(call: HttpCall, endpoints: Operation[]): Operation[] {
  const best = (segments: string[]) => {
    let score = -1;
    let matches: Operation[] = [];
    for (const operation of endpoints) {
      const value = matchRoute(segments, operation.path);
      if (value === undefined || value < score) continue;
      if (value > score) matches = [];
      score = value;
      matches.push(operation);
    }
    // A match made of parameters alone says nothing about which route is meant.
    return score > 0 ? matches : [];
  };

  let matches = best(call.segments);
  if (matches.length === 0 && call.segments[0] !== "api") matches = best(["api", ...call.segments]);
  return matches.filter((operation) =>
    !call.method || !operation.method || operation.method === "ALL" || operation.method === call.method);
}

function linkActions(
  program: SourceProgram,
  paths: string[],
  actions: Map<ts.Node, Operation>,
  add: (operation: Operation, file: string) => void
): void {
  const names = new Set([...actions.values()].map((operation) => operation.path));

  for (const file of paths) {
    const source = program.get(file);
    if (!source) continue;
    const link = (node: ts.Node) => {
      for (const declaration of declarationsOf(node, program)) {
        const operation = actions.get(declaration);
        if (operation && operation.file !== file) add(operation, file);
      }
    };
    walk(source, (node) => {
      if (ts.isImportSpecifier(node) || (ts.isImportClause(node) && node.name)) link(node.name!);
      else if (ts.isPropertyAccessExpression(node) && names.has(node.name.text)) link(node);
    });
  }
}

/**
 * The import graph with each named import pointing at the file that declares the
 * name, so using one export of a barrel does not pull in all of them.
 */
function declaringImports(program: SourceProgram, graph: FileGraph, resolve: ImportResolver): FileGraph {
  const result: FileGraph = {};

  for (const [file, targets] of Object.entries(graph)) {
    const declared = new Map<string, Set<string>>();
    const whole = new Set<string>();

    for (const statement of program.get(file)?.statements ?? []) {
      if (!ts.isImportDeclaration(statement)) continue;
      const module = program.checker.getSymbolAtLocation(statement.moduleSpecifier)?.declarations?.[0];
      if (!module || !ts.isSourceFile(module)) continue;
      const path = program.pathOf(module);
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      if (!clause || (bindings && ts.isNamespaceImport(bindings))) {
        whole.add(path);
        continue;
      }

      const files = declared.get(path) ?? new Set<string>();
      declared.set(path, files);
      // Types render nothing, so they link no page to a call.
      if (clause.isTypeOnly) continue;
      const names = [
        ...(clause.name ? [clause.name] : []),
        ...(bindings?.elements.filter((element) => !element.isTypeOnly).map((element) => element.name) ?? [])
      ];
      for (const name of names) {
        const declarations = declarationsOf(name, program);
        if (declarations.length === 0) {
          const element = name.parent;
          const exported = ts.isImportSpecifier(element) ? (element.propertyName ?? element.name).text : undefined;
          const component = exported === undefined ? null : reExportedDefault(module, path, exported, resolve);
          if (component) files.add(component);
          else whole.add(path);
        }
        for (const declaration of declarations) files.add(program.pathOf(declaration));
      }
    }

    result[file] = [...new Set(targets.flatMap((target) => {
      const files = declared.get(target);
      return files && !whole.has(target) ? [...files].filter((path) => path !== file) : [target];
    }))];
  }

  return result;
}

/**
 * Pages that can reach the calls. A page counts when the call is in its own file,
 * or when the imports leading up to it pass through code the browser runs: server
 * libraries imported by a page also call endpoints, but not because it was opened.
 * For the same reason the walk ends at a server module the browser has not reached.
 */
function screensOf(
  files: string[],
  reverse: FileGraph,
  anchors: Map<string, string[]>,
  runs: { browser: (file: string) => boolean; server: (file: string) => boolean }
): string[] {
  const screens = new Set<string>();
  const seen = new Set<string>();
  type Step = { file: string; inBrowser: boolean; direct: boolean };
  let level: Step[] = [];
  const queue = (into: Step[], file: string, inBrowser: boolean, direct: boolean) => {
    if (!inBrowser && runs.server(file)) return;
    const reached = inBrowser || runs.browser(file);
    const key = `${reached} ${file}`;
    if (seen.has(key)) return;
    seen.add(key);
    into.push({ file, inBrowser: reached, direct });
  };
  for (const file of files) queue(level, file, false, true);

  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: Step[] = [];
    for (const { file, inBrowser, direct } of level) {
      const pages = anchors.get(file);
      if (pages || LAYOUT_FILE.test(file)) {
        if (!direct && !inBrowser) continue;
        if (pages) for (const page of pages) screens.add(page);
        else screens.add(`layout ${posix.dirname(file)}`);
        continue;
      }
      for (const importer of reverse[file] ?? []) {
        if (isArchitectureSource(importer)) queue(next, importer, inBrowser, false);
      }
    }
    level = next;
  }

  return [...screens];
}

/**
 * `export { default as Hero } from "./Hero.svelte"`. The checker sees no default
 * export in a component's script, so the barrel line is read directly.
 */
function reExportedDefault(
  barrel: ts.SourceFile,
  path: string,
  name: string,
  resolve: ImportResolver
): string | null {
  for (const statement of barrel.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
    const from = statement.moduleSpecifier;
    const found = statement.exportClause.elements.some((element) =>
      element.name.text === name && element.propertyName?.text === "default");
    if (found && from && ts.isStringLiteral(from)) return resolve(path, from.text);
  }
  return null;
}
