import { ts } from "ts-morph";
import { propertyKeyName, unwrapExpression, walk } from "../detectors/astUtils.js";
import { stringConstant } from "./handlers.js";
import type { SourceProgram } from "./sourceProgram.js";

/** Places that call an API: fetch-like calls, HTTP clients, tRPC hooks and `/api/` strings. */

export type HttpCall = {
  file: string;
  /** Unknown when the method is not written at the call. */
  method?: string;
  segments: string[];
  /** The path is written down here, not passed to a request. */
  literal?: boolean;
  /** A full URL kept in a module-level value, such as a redirect address in server config. */
  linkOnly?: boolean;
};

export type ProcedureCall = { file: string; chain: string[] };

const FETCHERS = new Set([
  "fetch", "$fetch", "useFetch", "useLazyFetch", "ofetch", "useSWR", "useSWRImmutable", "useSWRMutation", "ky"
]);
const VERBS = new Set(["get", "post", "put", "patch", "delete"]);
const CLIENT_NAME = /(?:axios|api|http|client|fetcher|request|ky)$/i;
const PROCEDURE_METHODS = new Set([
  "useQuery", "useSuspenseQuery", "useInfiniteQuery", "useSuspenseInfiniteQuery", "useMutation",
  "useSubscription", "query", "mutate", "mutateAsync", "fetch", "prefetch", "ensureData",
  "queryOptions", "mutationOptions", "infiniteQueryOptions"
]);

export function findClientCalls(
  program: SourceProgram,
  paths: string[]
): { http: HttpCall[]; procedures: ProcedureCall[] } {
  const http: HttpCall[] = [];
  const procedures: ProcedureCall[] = [];

  for (const file of paths) {
    const source = program.get(file);
    if (!source) continue;
    const used = new Set<ts.Node>();

    walk(source, (node) => {
      if (ts.isCallExpression(node)) {
        const chain = procedureChain(node);
        if (chain) procedures.push({ file, chain });
        const call = httpCall(node, program);
        if (!call) return;
        used.add(call.url);
        const segments = toSegments(call.shape);
        if (segments) http.push({ file, segments, ...(call.method ? { method: call.method } : {}) });
        return;
      }
      // A path kept in a constant or a config object.
      if ((ts.isStringLiteral(node) || ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node))
        && !used.has(node) && !isNotACall(node)) {
        const shape = urlShape(node, program);
        if (!shape || !/^(?:\*)?\/api\//.test(shape)) return;
        const segments = toSegments(shape);
        // `/api/` alone is a prefix, not an endpoint.
        if (segments && segments.length > 1) {
          const linkOnly = shape.startsWith("*") && !ts.findAncestor(node, ts.isFunctionLike);
          http.push({ file, segments, literal: true, ...(linkOnly ? { linkOnly } : {}) });
        }
      }
    });
  }

  return { http, procedures };
}

const TEXT_METHODS = new Set([
  "startsWith", "endsWith", "includes", "indexOf", "lastIndexOf", "replace", "replaceAll", "match", "split", "some"
]);
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken
]);

/** Type keys, property names, and paths compared with the current URL. */
function isNotACall(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isLiteralTypeNode(parent) || ("name" in parent && parent.name === node)) return true;
  if (ts.isBinaryExpression(parent)) return COMPARISONS.has(parent.operatorToken.kind);
  if (ts.isCaseClause(parent)) return true;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    return ts.isPropertyAccessExpression(callee) && TEXT_METHODS.has(callee.name.text)
      && parent.arguments.includes(node as ts.Expression);
  }
  // `["/api/a", "/api/b"].includes(pathname)`
  return ts.isArrayLiteralExpression(parent) && ts.isPropertyAccessExpression(parent.parent)
    && TEXT_METHODS.has(parent.parent.name.text);
}

/** `trpc.post.list.useQuery()` is `["post", "list"]` behind a client object. */
function procedureChain(call: ts.CallExpression): string[] | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !PROCEDURE_METHODS.has(callee.name.text)) return undefined;
  const names: string[] = [];
  let current: ts.Expression = callee.expression;
  while (ts.isPropertyAccessExpression(current)) {
    names.unshift(current.name.text);
    current = current.expression;
  }
  return names.length >= 2 ? names : undefined;
}

function httpCall(
  call: ts.CallExpression,
  program: SourceProgram
): { url: ts.Expression; shape: string; method?: string } | undefined {
  const callee = unwrapExpression(call.expression);
  const [first, second] = call.arguments;
  if (!first) return undefined;

  let url: ts.Expression = first;
  let method: string | undefined;
  let needsRoot = true;

  if (ts.isIdentifier(callee) && FETCHERS.has(callee.text)) {
    method = callee.text === "useSWRMutation" ? undefined : methodOption(second, program);
  } else if (ts.isIdentifier(callee) && CLIENT_NAME.test(callee.text) && ts.isObjectLiteralExpression(first)) {
    const value = propertyValue(first, "url");
    if (!value) return undefined;
    url = value;
    method = methodOption(first, program);
  } else if (ts.isPropertyAccessExpression(callee) && VERBS.has(callee.name.text)) {
    const receiver = callee.expression.getText().split(".").pop()!.replace(/\(.*$/, "");
    if (!CLIENT_NAME.test(receiver)) return undefined;
    // A function argument means this registers a route and does not call one.
    if (call.arguments.some((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))) {
      return undefined;
    }
    method = callee.name.text.toUpperCase();
    needsRoot = false;
  } else {
    return undefined;
  }

  let shape = urlShape(url, program);
  if (shape === undefined) return undefined;
  // HTTP clients with a base URL take `users`; plain fetch takes a path from the root.
  if (!needsRoot && /^[a-z]/i.test(shape) && !shape.includes(":")) shape = `/${shape}`;
  else if (shape.startsWith("api/")) shape = `/${shape}`;
  return { url, shape, ...(method ? { method } : {}) };
}

function methodOption(options: ts.Expression | undefined, program: SourceProgram): string | undefined {
  if (!options) return "GET";
  const object = unwrapExpression(options);
  if (!ts.isObjectLiteralExpression(object)) return undefined;
  const value = propertyValue(object, "method");
  if (value) return stringConstant(value, program)?.toUpperCase();
  const hidden = object.properties.some((property) =>
    ts.isSpreadAssignment(property)
    || (ts.isShorthandPropertyAssignment(property) && property.name.text === "method"));
  return hidden ? undefined : "GET";
}

function propertyValue(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const property = object.properties.find((candidate): candidate is ts.PropertyAssignment =>
    ts.isPropertyAssignment(candidate) && propertyKeyName(candidate.name) === name);
  return property?.initializer;
}

/** A URL as text, with every part only known at runtime written as `*`. */
function urlShape(node: ts.Expression, program: SourceProgram): string | undefined {
  const expression = unwrapExpression(node);
  if (ts.isTemplateExpression(expression)) {
    return expression.head.text + expression.templateSpans
      .map((span) => `${stringConstant(span.expression, program) ?? "*"}${span.literal.text}`)
      .join("");
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = urlShape(expression.left, program);
    const right = urlShape(expression.right, program);
    return left === undefined && right === undefined ? undefined : `${left ?? "*"}${right ?? "*"}`;
  }
  return stringConstant(expression, program);
}

function toSegments(shape: string): string[] | undefined {
  const path = shape
    .replace(/[?#].*$/, "")
    // A leading runtime value followed by a slash is a base URL.
    .replace(/^\*(?=\/)/, "")
    .replace(/^(?:https?:)?\/\/[^/]+/, "");
  if (!path.startsWith("/")) return undefined;
  const segments = path.split("/").filter(Boolean);
  // `/links${query}`: a value glued to the last segment is a query string.
  const last = segments.at(-1);
  if (last && last !== "*" && last.endsWith("*") && !last.endsWith("-*")) {
    segments[segments.length - 1] = last.slice(0, -1);
  }
  return segments.length > 0 ? segments : undefined;
}

const PARAMETER = /^(?::|\[|\{|\$|<)/;
const CATCH_ALL = /^(?:\*|\[\[?\.\.\.|\{\*|:.*[*+]$|\$$)/;

/** Higher is a closer match; undefined when the call cannot reach the route. */
export function matchRoute(call: string[], route: string): number | undefined {
  const segments = route.split("/").filter(Boolean);
  let score = 0;

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (CATCH_ALL.test(segment)) {
      return call.length > index || segment.startsWith("[[") ? score : undefined;
    }
    const part = call[index];
    if (part === undefined) return undefined;
    if (PARAMETER.test(segment)) continue;
    if (part !== segment) return undefined;
    score += 1;
  }

  return call.length === segments.length ? score : undefined;
}
