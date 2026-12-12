import { ts } from "ts-morph";
import { propertyKeyName, unwrapExpression } from "../detectors/astUtils.js";
import type { Entry } from "./facts.js";
import { calleeName, declarationsOf, functionsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";
import type { Guard } from "./types.js";

/** What is shared by every way of finding the code behind an operation. */

export type Resolved = {
  file: string;
  line?: number;
  entries: Entry[];
  wrappers: string[];
  /** Guards declared by name, kept even when their code cannot be read. */
  guards?: Guard[];
  gaps: string[];
};

export type Wrapper = { label: string; callee: ts.Expression };

export const HANDLER_NOT_FOUND = "handler not found";

// Framework helpers that only mark a function as a handler.
const PLAIN_WRAPPERS = new Set([
  "defineEventHandler", "eventHandler", "defineCachedEventHandler", "cachedEventHandler"
]);
const MAX_LABEL = 80;
export const GUARD_NAME = /auth|session|jwt|guard|protect|permission|role|require|login|admin|signature|verify/i;

export const compact = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Exported values of a module by export name, followed through re-exports. */
export function moduleExports(source: ts.SourceFile, program: SourceProgram): Map<string, ts.Declaration> {
  const exports = new Map<string, ts.Declaration>();
  const symbol = program.checker.getSymbolAtLocation(source);
  if (!symbol) return exports;

  for (const entry of program.checker.getExportsOfModule(symbol)) {
    const target = entry.flags & ts.SymbolFlags.Alias ? program.checker.getAliasedSymbol(entry) : entry;
    const declaration = target.declarations?.find((candidate) =>
      !ts.isInterfaceDeclaration(candidate) && !ts.isTypeAliasDeclaration(candidate));
    if (declaration) exports.set(entry.name, declaration);
  }
  return exports;
}

/** The value a declaration binds, or the declaration itself when it is the function. */
export function valueOf(declaration: ts.Node): ts.Node {
  if (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) {
    return declaration.initializer ?? declaration;
  }
  return ts.isExportAssignment(declaration) ? declaration.expression : declaration;
}

/** Separates `withAuth(withLimit(handler))` into the handler and what wraps it. */
export function peel(node: ts.Node, program: SourceProgram): { handler: ts.Node; wrappers: Wrapper[] } {
  const wrappers: Wrapper[] = [];
  const seen = new Set<ts.Node>();
  let current = node;

  while (!seen.has(current)) {
    seen.add(current);
    if (ts.isIdentifier(current)) {
      const declaration = declarationsOf(current, program)[0];
      const initializer = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
      if (!initializer || !ts.isCallExpression(unwrapExpression(initializer))) break;
      current = initializer;
      continue;
    }
    if (!ts.isExpression(current)) break;

    const expression = unwrapExpression(current);
    if (!ts.isCallExpression(expression)) {
      current = expression;
      break;
    }
    const inner = wrappedFunction(expression, program);
    if (!inner) {
      current = expression;
      break;
    }
    const name = calleeName(expression.expression);
    if (!PLAIN_WRAPPERS.has(name)) {
      wrappers.push({ label: describeWrapper(name, expression, inner), callee: unwrapExpression(expression.expression) });
    }
    current = inner;
  }

  return { handler: current, wrappers };
}

function wrappedFunction(call: ts.CallExpression, program: SourceProgram): ts.Node | undefined {
  const inline = call.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
  if (inline) return inline;

  // createHandler({ handler: async () => {} })
  for (const argument of call.arguments) {
    if (!ts.isObjectLiteralExpression(argument)) continue;
    const handler = argument.properties.find((property) =>
      property.name !== undefined && propertyKeyName(property.name) === "handler");
    if (handler) return handler;
  }

  return [...call.arguments].reverse().find((argument) =>
    (ts.isIdentifier(argument) || ts.isPropertyAccessExpression(argument) || ts.isCallExpression(argument))
    && functionsOf(argument, program).length > 0);
}

/** `withWorkspace({ requiredPermissions: [...] })`: options often state who may call. */
function describeWrapper(name: string, call: ts.CallExpression, inner: ts.Node): string {
  const options = call.arguments
    .filter((argument) => argument !== inner && ts.isObjectLiteralExpression(argument) && !containsNode(argument, inner))
    .map((argument) => compact(argument.getText()));
  const label = options.length > 0 ? `${name}(${options.join(", ")})` : name;
  return label.length <= MAX_LABEL ? label : `${label.slice(0, MAX_LABEL - 1)}…`;
}

function containsNode(parent: ts.Node, child: ts.Node): boolean {
  for (let current: ts.Node | undefined = child; current; current = current.parent) {
    if (current === parent) return true;
  }
  return false;
}

/** Walk entries for a wrapper: the function itself and the chain it hangs on. */
export function wrapperEntries(wrapper: Wrapper): Entry[] {
  const entries: Entry[] = [{ node: wrapper.callee, wrapper: wrapper.label }];
  if (ts.isPropertyAccessExpression(wrapper.callee)) {
    entries.push({ node: wrapper.callee.expression, wrapper: wrapper.label });
  }
  return entries;
}

/** A middleware reference: `auth`, `requireRole("admin")`, `[a, b]`. */
export function middlewareOf(expression: ts.Expression): Wrapper[] {
  const node = unwrapExpression(expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(middlewareOf);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return [{ label: "inline middleware", callee: node }];
  }
  const callee = ts.isCallExpression(node) ? unwrapExpression(node.expression) : node;
  if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return [];
  const text = compact(node.getText());
  return [{ label: text.length <= 60 ? text : `${calleeName(callee)}()`, callee }];
}

/** Handler plus wrappers, from any value: a function, a reference or a wrapped call. */
export function resolveValue(
  value: ts.Node,
  at: ts.Node,
  program: SourceProgram,
  outer: Wrapper[] = []
): Resolved {
  const { handler, wrappers } = peel(value, program);
  const all = [...outer, ...wrappers];
  const targets = functionsOf(handler, program);
  // A handler declared in another file is reported there, not where it is registered.
  const location = targets.length === 1 && targets[0].getSourceFile() !== at.getSourceFile() ? targets[0] : at;

  return {
    file: program.pathOf(location),
    line: program.lineOf(location),
    entries: [{ node: handler }, ...all.flatMap(wrapperEntries)],
    wrappers: [...new Set(all.map((wrapper) => wrapper.label))],
    guards: unreadableGuards(all, program),
    gaps: targets.length === 0 ? [packageHandler(handler, program) ?? HANDLER_NOT_FOUND] : []
  };
}

/** Middleware from a package (`expressjwt`) cannot be read, but its name says what it is for. */
function unreadableGuards(wrappers: Wrapper[], program: SourceProgram): Guard[] {
  return wrappers
    .filter((wrapper) => GUARD_NAME.test(wrapper.label.split("(")[0])
      && wrapperEntries(wrapper).every((entry) => functionsOf(entry.node, program).length === 0))
    .map((wrapper) => ({ name: wrapper.label, errors: [] }));
}

/** `NextAuth(options)`: nothing to read, but worth saying who answers. */
function packageHandler(node: ts.Node, program: SourceProgram, seen = new Set<ts.Node>()): string | undefined {
  if (seen.has(node)) return undefined;
  seen.add(node);
  if (ts.isCallExpression(node)) return packageHandler(unwrapExpression(node.expression), program, seen);
  if (ts.isPropertyAccessExpression(node)) return packageHandler(node.expression, program, seen);
  if (!ts.isIdentifier(node)) return undefined;

  // The name as bound here (to see a package import), then what an alias points at.
  const binding = program.checker.getSymbolAtLocation(node)?.declarations?.[0];
  const statement = binding ? importStatement(binding) : undefined;
  if (!statement || program.checker.getSymbolAtLocation(statement.moduleSpecifier)) {
    const declaration = declarationsOf(node, program)[0];
    const holder = declaration && ts.isBindingElement(declaration) ? declaration.parent.parent : declaration;
    return holder && ts.isVariableDeclaration(holder) && holder.initializer
      ? packageHandler(unwrapExpression(holder.initializer), program, seen)
      : undefined;
  }
  if (!ts.isStringLiteral(statement.moduleSpecifier)) return undefined;
  const specifier = statement.moduleSpecifier.text;
  return /^[.~#]/.test(specifier) ? undefined : `handled by ${node.text} from the package "${specifier}"`;
}

function importStatement(declaration: ts.Node): ts.ImportDeclaration | undefined {
  if (!ts.isImportSpecifier(declaration) && !ts.isImportClause(declaration) && !ts.isNamespaceImport(declaration)) {
    return undefined;
  }
  let current: ts.Node = declaration;
  while (current.parent && !ts.isImportDeclaration(current)) current = current.parent;
  return ts.isImportDeclaration(current) ? current : undefined;
}

/** The text of a literal or of a constant that is one string. */
export function stringConstant(node: ts.Expression | undefined, program: SourceProgram): string | undefined {
  if (!node) return undefined;
  const expression = unwrapExpression(node);
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text;
  if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
  const type = program.checker.getTypeAtLocation(expression);
  return type.isStringLiteral() ? type.value : undefined;
}

/** How many trailing segments of `path` the registered `literal` accounts for. */
export function suffixScore(path: string, literal: string): number | undefined {
  const whole = path.split("/").filter(Boolean);
  const part = literal.split("/").filter(Boolean);
  if (part.length > whole.length) return undefined;
  const offset = whole.length - part.length;
  return part.every((segment, index) => whole[offset + index] === segment) ? part.length : undefined;
}

/** `import("./x")` as the module's exports, wherever it is written inside `node`. */
export function dynamicImportExports(
  node: ts.Node,
  program: SourceProgram
): Map<string, ts.Declaration> | undefined {
  let found: Map<string, ts.Declaration> | undefined;
  const visit = (current: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(current) && current.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = current.arguments;
      const symbol = specifier ? program.checker.getSymbolAtLocation(specifier) : undefined;
      const source = symbol?.declarations?.find(ts.isSourceFile);
      if (source) found = moduleExports(source, program);
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}
