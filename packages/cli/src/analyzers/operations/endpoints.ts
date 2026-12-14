import { ts } from "ts-morph";
import { propertyKeyName, unwindChain, unwrapExpression, walk } from "../detectors/astUtils.js";
import type { RouteInfo } from "../detectors/index.js";
import { joinRoutePaths } from "../detectors/routeUtils.js";
import {
  GUARD_NAME,
  middlewareOf,
  moduleExports,
  resolveValue,
  stringConstant,
  suffixScore,
  valueOf,
  wrapperEntries,
  HANDLER_NOT_FOUND,
  type Resolved,
  type Wrapper
} from "./handlers.js";
import { declarationsOf, functionsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";

/** The code behind one API route and method. */

// Routes registered by exporting a function from a file.
const FILE_ROUTE = /(?:^|\/)(?:pages\/api|server\/api|server\/routes)\/|(?:^|\/)app\/(?:.*\/)?(?:sitemap|robots|manifest)\.[jt]sx?$/;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const NEST_METHODS = new Set(["Get", "Post", "Put", "Patch", "Delete", "Options", "Head", "All"]);
const ROUTE_HOOKS = new Set(["preHandler", "onRequest", "preValidation", "preParsing", "beforeHandle"]);
const CHAIN_HOOKS = new Set(["use", "onBeforeHandle"]);

export function resolveEndpoint(
  route: RouteInfo,
  method: string | undefined,
  program: SourceProgram
): Resolved {
  const file = route.handler ?? route.file;
  const source = program.get(file);
  const missing: Resolved = { file, entries: [], wrappers: [], gaps: [HANDLER_NOT_FOUND] };
  if (!source) return missing;

  if (route.action) return controllerMethod(route, source, route.action, program, missing);

  return exportedHandler(source, method, program)
    ?? decoratorHandler(source, route.path, method, program)
    ?? registeredHandler(source, route.path, method, program)
    ?? defaultHandler(source, file, program)
    ?? missing;
}

/** Methods a route file exports, including through `export * from`. */
export function exportedMethods(route: RouteInfo, program: SourceProgram): string[] {
  const source = program.get(route.handler ?? route.file);
  if (!source) return [];
  const exports = moduleExports(source, program);
  return HTTP_METHODS.filter((method) => exports.has(method));
}

/** `export const GET = ...` (Next, SvelteKit, Astro) and Remix `loader` / `action`. */
function exportedHandler(
  source: ts.SourceFile,
  method: string | undefined,
  program: SourceProgram
): Resolved | undefined {
  if (!method) return undefined;
  const exports = moduleExports(source, program);
  const declaration = exports.get(method)
    ?? (method === "GET"
      ? exports.get("loader") ?? exports.get("clientLoader")
      : exports.get("action") ?? exports.get("clientAction"))
    ?? exports.get("ALL");
  return declaration ? resolveValue(exportedValue(declaration, program), declaration, program) : undefined;
}

/** `export const { POST } = serve(handler)`: when the key cannot be followed, read the call. */
function exportedValue(declaration: ts.Declaration, program: SourceProgram): ts.Node {
  if (!ts.isBindingElement(declaration) || functionsOf(declaration, program).length > 0) {
    return valueOf(declaration);
  }
  const holder = declaration.parent.parent;
  return ts.isVariableDeclaration(holder) && holder.initializer ? holder.initializer : declaration;
}

function defaultHandler(source: ts.SourceFile, file: string, program: SourceProgram): Resolved | undefined {
  if (!FILE_ROUTE.test(file)) return undefined;
  const declaration = moduleExports(source, program).get("default");
  return declaration ? resolveValue(valueOf(declaration), declaration, program) : undefined;
}

type Registration = {
  score: number;
  call: ts.CallExpression;
  handler: ts.Node;
  middleware: Wrapper[];
};

/** `router.get("/x", auth, handler)` and its relatives. */
function registeredHandler(
  source: ts.SourceFile,
  path: string,
  method: string | undefined,
  program: SourceProgram
): Resolved | undefined {
  const registrations: Registration[] = [];

  walk(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const name = node.expression.name.text;
    if (name === "route") {
      const object = routeObject(node, path, method, program);
      if (object) registrations.push(object);
      if (object || node.arguments.length < 3) return;
    }
    const verb = name.toLowerCase() === "del" ? "delete" : name.toLowerCase();
    if (method && verb !== method.toLowerCase() && verb !== "all") return;

    let literal = stringConstant(node.arguments[0], program);
    let rest = node.arguments.slice(1);
    if (literal === undefined) {
      literal = chainedRoutePath(node.expression.expression, program);
      rest = node.arguments.slice(0);
    }
    if (literal === undefined || (literal !== "" && !literal.startsWith("/")) || rest.length === 0) return;
    const score = suffixScore(path, literal);
    if (score === undefined) return;

    let handler = rest[rest.length - 1];
    let middleware = rest.slice(0, -1);
    let options: ts.ObjectLiteralExpression | undefined;
    const last = unwrapExpression(handler);
    if (ts.isObjectLiteralExpression(last)) {
      options = last;
      if (rest.length > 1) {
        handler = rest[rest.length - 2];
        middleware = rest.slice(0, -2);
      }
    } else {
      options = middleware.map(unwrapExpression).find(ts.isObjectLiteralExpression);
      middleware = middleware.filter((item) => unwrapExpression(item) !== options);
    }

    registrations.push({
      score,
      call: node,
      handler: handlerProperty(handler) ?? handler,
      middleware: [...middleware.flatMap(middlewareOf), ...hooksOf(options)]
    });
  });

  if (registrations.length === 0) return undefined;
  const best = Math.max(...registrations.map((registration) => registration.score));
  const matches = registrations.filter((registration) => registration.score === best);
  const [match] = matches;

  const outer = [
    ...sharedMiddleware(source, match.call),
    ...pathMiddleware(source, match.call, program),
    ...match.middleware
  ];
  // In a chain, the line of the verb is the line of the route, not the line the chain starts on.
  const at = ts.isPropertyAccessExpression(match.call.expression) ? match.call.expression.name : match.call.expression;
  const resolved = resolveValue(match.handler, at, program, outer);
  if (matches.length > 1) resolved.gaps.push("several handlers match this path; the first one is shown");
  return resolved;
}

/** Fastify `app.route({ method, url, handler })`. */
function routeObject(
  call: ts.CallExpression,
  path: string,
  method: string | undefined,
  program: SourceProgram
): Registration | undefined {
  const [first] = call.arguments;
  if (!first || !ts.isObjectLiteralExpression(first)) return undefined;
  const property = (name: string) => first.properties.find((candidate) =>
    candidate.name !== undefined && propertyKeyName(candidate.name) === name);

  const url = property("url") ?? property("path");
  const literal = url && ts.isPropertyAssignment(url) ? stringConstant(url.initializer, program) : undefined;
  const handler = property("handler");
  if (literal === undefined || !handler) return undefined;
  const score = suffixScore(path, literal);
  if (score === undefined) return undefined;

  const declared = property("method");
  if (method && declared && !declared.getText().toUpperCase().includes(method)) return undefined;
  return { score, call, handler, middleware: hooksOf(first) };
}

function handlerProperty(node: ts.Node): ts.Node | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  return node.properties.find((property) =>
    property.name !== undefined && propertyKeyName(property.name) === "handler");
}

function hooksOf(options: ts.ObjectLiteralExpression | undefined): Wrapper[] {
  return (options?.properties ?? []).flatMap((property) => {
    if (!property.name || !ROUTE_HOOKS.has(propertyKeyName(property.name) ?? "")) return [];
    if (ts.isPropertyAssignment(property)) return middlewareOf(property.initializer);
    return ts.isShorthandPropertyAssignment(property) ? middlewareOf(property.name) : [];
  });
}

/** `router.route("/x").get(a).post(b)` */
function chainedRoutePath(receiver: ts.Expression, program: SourceProgram): string | undefined {
  const route = unwindChain(receiver).calls.find((call) => call.name === "route");
  return route ? stringConstant(route.args[0], program) : undefined;
}

/** Middleware applied to the same router, or earlier in the same chain, without a path. */
function sharedMiddleware(source: ts.SourceFile, route: ts.CallExpression): Wrapper[] {
  const { root, calls } = unwindChain(route);
  const found: Wrapper[] = [];

  for (const call of calls) {
    if (call.node === route) break;
    if (CHAIN_HOOKS.has(call.name) && call.args.length > 0 && !ts.isStringLiteralLike(call.args[0])) {
      found.push(...call.args.flatMap(middlewareOf));
    }
  }
  if (!ts.isIdentifier(root)) return found;
  found.push(...pluginHooks(source, route, root));

  walk(source, (node) => {
    if (
      !ts.isCallExpression(node)
      || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== "use"
      || !ts.isIdentifier(node.expression.expression)
      || node.expression.expression.text !== root.text
      || node.pos >= route.pos
    ) return;
    const [first] = node.arguments;
    if (first && !ts.isStringLiteralLike(first)) found.push(...node.arguments.flatMap(middlewareOf));
  });
  return found;
}

/**
 * Fastify `fastify.addHook("preHandler", auth)` runs for the routes of its own plugin and the
 * plugins nested inside it, and only for routes registered after it. A hook inside a nested
 * `register(async (fastify) => { ... })` therefore leaves the routes outside it alone.
 */
function pluginHooks(source: ts.SourceFile, route: ts.CallExpression, root: ts.Identifier): Wrapper[] {
  const scopeOfRoute = ancestorScopes(route);
  const found: Wrapper[] = [];

  walk(source, (node) => {
    if (
      !ts.isCallExpression(node)
      || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== "addHook"
      || node.pos >= route.pos
    ) return;
    const receiver = unwrapExpression(node.expression.expression);
    const [name, handler] = node.arguments;
    if (!ts.isIdentifier(receiver) || receiver.text !== root.text || !handler) return;
    if (!ts.isStringLiteralLike(name) || !ROUTE_HOOKS.has(name.text)) return;
    if (scopeOfRoute.includes(ownScope(node))) found.push(...middlewareOf(handler));
  });
  return found;
}

function ownScope(node: ts.Node): ts.Node {
  let current: ts.Node = node.parent;
  while (current.parent && !ts.isFunctionLike(current)) current = current.parent;
  return current;
}

function ancestorScopes(node: ts.Node): ts.Node[] {
  const scopes: ts.Node[] = [];
  let scope = ownScope(node);
  scopes.push(scope);
  while (scope.parent) {
    scope = ownScope(scope);
    scopes.push(scope);
  }
  return scopes;
}

/** Guards mounted on a path of the same router: `app.use("/admin/*", requireAdmin)`. */
function pathMiddleware(source: ts.SourceFile, route: ts.CallExpression, program: SourceProgram): Wrapper[] {
  const { root } = unwindChain(route);
  const path = stringConstant(route.arguments[0], program);
  if (!ts.isIdentifier(root) || path === undefined) return [];
  // Express mounts on a prefix; Hono only does so with a wildcard.
  const exact = /from\s+["']hono["'/]/.test(source.text);
  const found: Wrapper[] = [];

  walk(source, (node) => {
    if (
      !ts.isCallExpression(node)
      || !ts.isPropertyAccessExpression(node.expression)
      || node.expression.name.text !== "use"
      || !ts.isIdentifier(node.expression.expression)
      || node.expression.expression.text !== root.text
      || node.pos >= route.pos
    ) return;
    const pattern = stringConstant(node.arguments[0], program);
    if (pattern === undefined || !covers(pattern, path, exact)) return;
    found.push(...node.arguments.slice(1).flatMap(middlewareOf)
      .filter((wrapper) => GUARD_NAME.test(wrapper.label.split("(")[0])));
  });
  return found;
}

function covers(pattern: string, path: string, exact: boolean): boolean {
  const wildcard = pattern.endsWith("*");
  const base = pattern.replace(/\*+$/, "").replace(/\/+$/, "");
  return path === base || ((wildcard || !exact) && path.startsWith(`${base}/`));
}

/** A route that names its controller method, with the middleware of its registration. */
function controllerMethod(
  route: RouteInfo,
  source: ts.SourceFile,
  name: string,
  program: SourceProgram,
  missing: Resolved
): Resolved {
  const declaration = moduleExports(source, program).get("default");
  const method = declaration && ts.isClassDeclaration(declaration)
    ? declaration.members.find((member): member is ts.MethodDeclaration =>
      ts.isMethodDeclaration(member) && member.name.getText() === name)
    : undefined;
  const resolved = method ? resolveValue(method, method, program) : missing;
  const middleware = [...new Set(route.middleware ?? [])];
  // Registered middleware runs whether or not the method can be read.
  return {
    ...resolved,
    wrappers: [...middleware, ...resolved.wrappers],
    guards: middleware
      .filter((label) => GUARD_NAME.test(label.split("(")[0]))
      .map((label) => ({ name: label, errors: [] }))
  };
}

/** Nest: the controller method whose decorators compose to this path. */
function decoratorHandler(
  source: ts.SourceFile,
  path: string,
  method: string | undefined,
  program: SourceProgram
): Resolved | undefined {
  if (!source.text.includes("@Controller")) return undefined;

  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue;
    const controller = decoratorsOf(statement).find((decorator) => decorator.name === "Controller");
    if (!controller) continue;
    const prefixes = literalPaths(controller.args[0], program);

    for (const member of statement.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const decorators = decoratorsOf(member);
      const verb = decorators.find((decorator) => NEST_METHODS.has(decorator.name));
      if (!verb || (method && verb.name !== "All" && verb.name.toUpperCase() !== method)) continue;
      const matches = prefixes.some((prefix) => literalPaths(verb.args[0], program).some((sub) =>
        joinRoutePaths(prefix, sub) === joinRoutePaths(path)));
      if (!matches) continue;

      const guards = [...decoratorsOf(statement), ...decorators]
        .filter((decorator) => decorator.name === "UseGuards")
        .flatMap((decorator) => decorator.args.flatMap(middlewareOf));
      const middleware = moduleMiddleware(program, path, method, statement);
      const resolved = resolveValue(member, member, program);
      for (const guard of guards) {
        resolved.entries.push(...guardEntries(guard, program));
        resolved.wrappers.push(guard.label);
      }
      for (const item of middleware) {
        resolved.entries.push(...guardEntries(item, program, "use"));
        resolved.wrappers.push(item.label);
      }
      resolved.guards = [
        ...guards,
        ...middleware.filter((item) => GUARD_NAME.test(item.label))
      ].map((guard) => ({ name: guard.label, errors: [] }));
      return resolved;
    }
  }
  return undefined;
}

/**
 * Nest `consumer.apply(AuthMiddleware).forRoutes({ path: "user", method: RequestMethod.GET })`
 * in a module. Only literal targets count: a path, a `{ path, method }` object or the controller
 * class itself. A call with `.exclude(...)` is left out, since which routes it skips is not read.
 */
function moduleMiddleware(
  program: SourceProgram,
  path: string,
  method: string | undefined,
  controller: ts.ClassDeclaration
): Wrapper[] {
  const found: Wrapper[] = [];

  for (const file of program.paths) {
    const source = program.get(file);
    if (!source?.text.includes(".forRoutes(")) continue;
    walk(source, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      if (node.expression.name.text !== "forRoutes") return;
      const { calls } = unwindChain(node);
      const apply = calls.find((call) => call.name === "apply");
      if (!apply || calls.some((call) => call.name === "exclude")) return;
      if (node.arguments.some((target) => targetsRoute(target, path, method, controller))) {
        found.push(...apply.args.flatMap(middlewareOf));
      }
    });
  }
  return found;
}

function targetsRoute(
  target: ts.Expression,
  path: string,
  method: string | undefined,
  controller: ts.ClassDeclaration
): boolean {
  const node = unwrapExpression(target);
  if (ts.isIdentifier(node)) return node.text === controller.name?.text;
  if (ts.isStringLiteralLike(node)) return pathCovers(node.text, path);
  if (!ts.isObjectLiteralExpression(node)) return false;

  const read = (name: string) => node.properties.find((property): property is ts.PropertyAssignment =>
    ts.isPropertyAssignment(property) && propertyKeyName(property.name) === name);
  const declaredPath = read("path");
  if (!declaredPath || !ts.isStringLiteralLike(declaredPath.initializer)) return false;
  if (!pathCovers(declaredPath.initializer.text, path)) return false;

  const declared = read("method")?.initializer.getText().split(".").pop()?.toUpperCase();
  return !declared || declared === "ALL" || !method || declared === method.toUpperCase();
}

/** `*` in a Nest route path stands for anything. */
function pathCovers(pattern: string, path: string): boolean {
  const normal = joinRoutePaths(pattern);
  if (!normal.includes("*")) return normal === joinRoutePaths(path);
  const expression = normal.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${expression}$`).test(joinRoutePaths(path));
}

/** A Nest guard is a class: what it checks is in `canActivate`; middleware in `use`. */
function guardEntries(guard: Wrapper, program: SourceProgram, entry = "canActivate") {
  const methods = declarationsOf(guard.callee, program)
    .filter(ts.isClassDeclaration)
    .flatMap((declaration) => declaration.members.filter((member) =>
      ts.isMethodDeclaration(member) && member.name.getText() === entry));
  return methods.length > 0
    ? methods.map((node) => ({ node, wrapper: guard.label }))
    : wrapperEntries(guard);
}

type Decorator = { name: string; args: readonly ts.Expression[] };

function decoratorsOf(node: ts.ClassDeclaration | ts.MethodDeclaration): Decorator[] {
  return (ts.getDecorators(node) ?? []).flatMap(({ expression }) => {
    if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression)) return [];
    return [{ name: expression.expression.text, args: expression.arguments }];
  });
}

function literalPaths(node: ts.Expression | undefined, program: SourceProgram): string[] {
  if (!node) return [""];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((item) => literalPaths(item, program));
  if (ts.isObjectLiteralExpression(node)) {
    const property = node.properties.find((candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) && propertyKeyName(candidate.name) === "path");
    return property ? literalPaths(property.initializer, program) : [""];
  }
  return [stringConstant(node, program) ?? ""];
}
