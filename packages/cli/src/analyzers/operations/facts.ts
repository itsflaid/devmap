import { ts } from "ts-morph";
import { unwrapExpression } from "../detectors/astUtils.js";
import { hasDirective } from "./directives.js";
import { readDataAccess, readNestedWrites, readTaggedSql, RAW_SQL, type Access, type DataModels } from "./dataAccess.js";
import { errorCodeOf, isAuthCode } from "./errorCodes.js";
import { calleeName, declarationsOf, functionsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";
import type { DataAccess, Guard, ProjectCall } from "./types.js";

/** Walks a handler and everything it calls in this project. */

/** `viaKey` tells apart two helpers with the same name, for shared-helper grouping. */
export type FoundAccess = DataAccess & { viaKey?: string };

export type Facts = {
  /** Files whose code was walked. */
  files: string[];
  data: FoundAccess[];
  errors: string[];
  guards: Guard[];
  calls: Array<ProjectCall & { key: string }>;
  gaps: string[];
};

export type Entry = {
  node: ts.Node;
  /** Set for wrappers: their data and guards are reported under this name. */
  wrapper?: string;
  /** Parts of the entry that belong to another operation. */
  exclude?: ts.Node[];
};

export type CollectOptions = {
  followJsx?: boolean;
  /** The operation's file: calls and checks written there get a line. */
  home?: string;
};

export type FactCollector = (entries: Entry[], options?: CollectOptions) => Facts;

type Body = ts.FunctionLikeDeclaration | ts.SourceFile;
type Site = { file: string; line: number };

/** One thing a function body does, in source order. */
type Step =
  | { type: "error"; code: string; site: Site }
  | { type: "data"; access: DataAccess }
  | { type: "session"; name: string; site: Site }
  | { type: "branch" }
  | {
    type: "call";
    name: string;
    targets: ts.FunctionLikeDeclaration[];
    throughInterface: boolean;
    site: Site;
  };

const MAX_DEPTH = 6;
/** The handler refuses requests itself. */
export const INLINE_CHECK = "check in handler";
const SESSION_MEMBERS = new Set(["getUser", "getSession", "getClaims"]);
const SESSION_MEMBER = /\.(?:auth\.getUser|auth\.getSession|auth\.getClaims|api\.getSession)$/;
const SESSION_FUNCTIONS = new Set(["auth", "getServerSession", "currentUser", "getAuth", "getSession"]);
const SESSION_PACKAGE = /["'](?:next-auth|@auth\/|@clerk\/|better-auth|lucia)/;

type Sink = {
  data: FoundAccess[];
  /** Codes raised in the body the sink was opened for. */
  own: Set<string>;
  all: Set<string>;
  gaps: Set<string>;
  session: boolean;
  /** Something is decided here: a helper that only builds a response decides nothing. */
  branches: boolean;
};

const sink = (): Sink =>
  ({ data: [], own: new Set(), all: new Set(), gaps: new Set(), session: false, branches: false });

/** Each body is read once, however many operations reach it. */
export function createFactCollector(program: SourceProgram, models: DataModels): FactCollector {
  const plain = new Map<Body, Step[]>();
  const withJsx = new Map<Body, Step[]>();

  return (entries, options = {}) => {
    const cache = options.followJsx ? withJsx : plain;
    const stepsOf = (body: Body, exclude?: ts.Node[]): Step[] => {
      if (exclude?.length) return readSteps(body, program, models, options.followJsx === true, exclude);
      let steps = cache.get(body);
      if (!steps) {
        steps = readSteps(body, program, models, options.followJsx === true);
        cache.set(body, steps);
      }
      return steps;
    };
    return collect(entries, program, stepsOf, options.home);
  };
}

function collect(
  entries: Entry[],
  program: SourceProgram,
  stepsOf: (body: Body, exclude?: ts.Node[]) => Step[],
  home?: string
): Facts {
  const root = sink();
  const files = new Set<string>();
  let refusedAt: number | undefined;
  const guards = new Map<string, Guard>();
  const calls = new Map<string, ProjectCall & { key: string }>();
  const errors = new Set<string>();

  const lineOf = (site: Site | undefined) => site && site.file === home ? { line: site.line } : {};

  /** Keeps the first mention, and the first line any mention has. */
  const keep = <T extends { line?: number }>(map: Map<string, T>, key: string, value: T) => {
    const known = map.get(key);
    if (!known) map.set(key, value);
    else if (known.line === undefined && value.line !== undefined) known.line = value.line;
  };

  /** Folds what one direct callee (or wrapper) leads to into the handler's facts. */
  const merge = (child: Sink, name: string, file: string, key: string, site?: Site) => {
    for (const access of child.data) root.data.push({ ...access, via: name, viaKey: key });
    for (const gap of child.gaps) root.gaps.add(gap);
    for (const code of child.own) errors.add(code);
    const auth = [...child.all].filter(isAuthCode);
    if (child.session || (auth.length > 0 && (child.branches || child.data.length > 0))) {
      const own = [...child.own].filter((code) => auth.length > 0 || code === "redirect");
      const codes = [...new Set([...auth, ...own])].sort();
      keep(guards, key, { name, file, errors: codes, ...lineOf(site) });
      for (const code of codes) errors.add(code);
    }
  };

  const run = (body: Body, into: Sink, depth: number, seen: Set<Body>, exclude?: ts.Node[]) => {
    const wholeFile = ts.isSourceFile(body) ? body : undefined;
    if (seen.has(body)) return;
    seen.add(body);
    files.add(program.pathOf(body));

    for (const step of stepsOf(body, exclude)) {
      if (step.type === "error") {
        into.all.add(step.code);
        // At depth 0 the body is the handler's; at depth 1 it is the callee the sink is for.
        if (depth <= 1) into.own.add(step.code);
        if (depth === 0 && isAuthCode(step.code)) refusedAt ??= lineOf(step.site).line;
      } else if (step.type === "data") {
        into.data.push({ ...step.access });
        if (step.access.model === RAW_SQL) into.gaps.add("raw SQL: tables and filters are not read");
        if (step.access.operation === "createQueryBuilder") {
          into.gaps.add("query builder: filters and joins are not read");
        }
      } else if (step.type === "branch") {
        into.branches = true;
      } else if (step.type === "session") {
        into.session = true;
        if (depth === 0) keep(guards, step.name, { name: step.name, errors: [], ...lineOf(step.site) });
      } else {
        // A function of a file that is walked whole has been read already.
        const targets = step.targets.filter((target) =>
          target !== body && (!wholeFile || target.getSourceFile() !== wholeFile));
        if (step.throughInterface) {
          into.gaps.add(`${step.name} goes through an interface; its implementation is not followed`);
        }
        if (targets.length > 0 && depth >= MAX_DEPTH) {
          into.gaps.add(`stopped ${MAX_DEPTH} calls deep`);
          continue;
        }
        for (const target of targets) {
          if (depth > 0) {
            run(target, into, depth + 1, seen);
            continue;
          }
          const file = program.pathOf(target);
          const key = `${file}:${target.pos}`;
          // Two objects can share one method, and the handler calls both.
          keep(calls, `${key} ${step.name}`, { name: step.name, file, key, ...lineOf(step.site) });
          const child = sink();
          run(target, child, 1, new Set(seen));
          merge(child, step.name, file, key, step.site);
        }
      }
    }
  };

  for (const entry of entries) {
    const targets = ts.isSourceFile(entry.node) ? [entry.node] : functionsOf(entry.node, program);
    for (const target of targets) {
      if (entry.wrapper === undefined) {
        run(target, root, 0, new Set(), entry.exclude);
        continue;
      }
      const child = sink();
      run(target, child, 1, new Set());
      merge(child, entry.wrapper, program.pathOf(target), `${program.pathOf(target)}:${target.pos}`);
    }
  }
  for (const code of root.own) errors.add(code);
  const inline = [...root.own].filter(isAuthCode).sort();
  if (inline.length > 0) {
    keep(guards, "inline", {
      name: INLINE_CHECK, errors: inline, ...(refusedAt === undefined ? {} : { line: refusedAt })
    });
  }

  const unique = new Map<string, FoundAccess>();
  for (const access of root.data) {
    const key = `${access.file}:${access.line}:${access.model}:${access.operation}`;
    if (!unique.has(key)) unique.set(key, access);
  }

  // A session read and the project function that performs it are one check.
  const found = [...guards.values()];
  const named = new Set(found.flatMap((guard) => guard.file ? [guard.name] : []));

  return {
    files: [...files],
    data: [...unique.values()],
    errors: [...errors].sort(),
    guards: found.filter((guard) => guard.file || !named.has(guard.name)),
    calls: [...calls.values()],
    gaps: [...root.gaps].sort()
  };
}

function readSteps(
  fn: Body,
  program: SourceProgram,
  models: DataModels,
  followJsx: boolean,
  exclude?: ts.Node[]
): Step[] {
  const steps: Step[] = [];

  const siteOf = (node: ts.Node): Site => ({ file: program.pathOf(node), line: program.lineOf(node) });

  const record = (access: Access, node: ts.Node) => {
    steps.push({ type: "data", access: { ...access, file: program.pathOf(node), line: program.lineOf(node) } });
  };

  // A client component only calls a server action when the user acts, so a page does not run it.
  const client = followJsx && isClientModule(fn.getSourceFile());

  const follow = (expression: ts.Node, name: () => string, at: ts.Node = expression) => {
    const declarations = declarationsOf(expression, program);
    const targets = [...new Set(declarations.flatMap((declaration) => functionsOf(declaration, program)))]
      .filter((target) => !client || !hasDirective(target.getSourceFile(), "use server"));
    const throughInterface = targets.length === 0
      && declarations.some((declaration) => ts.isMethodSignature(declaration));
    if (targets.length > 0 || throughInterface) {
      steps.push({ type: "call", name: name(), targets, throughInterface, site: siteOf(at) });
    }
  };

  const visit = (node: ts.Node) => {
    if (exclude?.includes(node)) return;
    const code = errorCodeOf(node);
    if (code) steps.push({ type: "error", code, site: siteOf(node) });
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isSwitchStatement(node)) {
      steps.push({ type: "branch" });
    }

    if (ts.isTaggedTemplateExpression(node)) {
      const access = readTaggedSql(node);
      if (access) record(access, node);
    } else if (ts.isCallExpression(node)) {
      const access = readDataAccess(node, models, program);
      if (access) {
        record(access, node);
        for (const nested of readNestedWrites(node, models)) record(nested, node);
      } else if (node.expression.kind !== ts.SyntaxKind.ImportKeyword) {
        const callee = unwrapExpression(node.expression);
        if (isSessionRead(callee, program)) {
          steps.push({ type: "session", name: calleeName(callee), site: siteOf(node) });
        }
        if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) {
          follow(callee, () => calleeName(callee), node);
        }
        // A function passed by name (`transaction(createOrder)`) runs as part of this call.
        for (const argument of node.arguments) {
          if (!ts.isIdentifier(argument)) continue;
          const declared = declarationsOf(argument, program).some((declaration) =>
            ts.isFunctionDeclaration(declaration)
            || (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
              && ts.isFunctionLike(declaration.initializer)));
          if (declared) follow(argument, () => argument.text);
        }
      }
    } else if (
      followJsx
      && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && ts.isIdentifier(node.tagName)
      && /^[A-Z]/.test(node.tagName.text)
    ) {
      const tag = node.tagName;
      follow(tag, () => tag.text);
    }

    ts.forEachChild(node, visit);
  };

  const body = ts.isSourceFile(fn) ? fn : fn.body!;
  if (ts.isSourceFile(body)) ts.forEachChild(body, visit);
  else visit(body);
  return steps;
}

const CLIENT_HOOK = /\buse(?:State|Effect|Transition|ActionState|Optimistic|Action|Router)\s*[(<]/;

function isClientModule(source: ts.SourceFile): boolean {
  return hasDirective(source, "use client") || CLIENT_HOOK.test(source.text);
}

/** A call that reads who is signed in, through a known auth library. */
function isSessionRead(callee: ts.Expression, program: SourceProgram): boolean {
  if (ts.isPropertyAccessExpression(callee)) {
    return SESSION_MEMBERS.has(callee.name.text) && SESSION_MEMBER.test(callee.getText().replace(/\s+/g, ""));
  }
  if (!ts.isIdentifier(callee) || !SESSION_FUNCTIONS.has(callee.text)) return false;

  const binding = program.checker.getSymbolAtLocation(callee)?.declarations?.[0];
  if (binding && ts.isImportSpecifier(binding)) {
    const statement = binding.parent.parent.parent;
    if (ts.isImportDeclaration(statement) && SESSION_PACKAGE.test(statement.moduleSpecifier.getText())) return true;
  }
  return declarationsOf(callee, program).some((declaration) =>
    SESSION_PACKAGE.test(declaration.getSourceFile().text));
}
