import { ts } from "ts-morph";
import { propertyKeyName, unwindChain, walk } from "../detectors/astUtils.js";
import type { RouteInfo } from "../detectors/index.js";
import { compact, middlewareOf, resolveValue, HANDLER_NOT_FOUND, type Resolved, type Wrapper } from "./handlers.js";
import type { SourceProgram } from "./sourceProgram.js";

/** The code behind one tRPC procedure. */

const TERMINALS = new Set(["query", "mutation", "subscription"]);

export function isProcedureRoute(route: RouteInfo): boolean {
  return route.path.startsWith("/trpc/")
    && (route.methods ?? []).some((method) => method === "QUERY" || method === "MUTATION");
}

export function resolveProcedure(route: RouteInfo, program: SourceProgram): Resolved {
  const missing: Resolved = { file: route.file, entries: [], wrappers: [], gaps: [HANDLER_NOT_FOUND] };
  const source = program.get(route.file);
  const match = /^\/trpc\/(?:(.*)\.)?([^.]+)$/.exec(route.path);
  if (!source || !match) return missing;
  const [, router = "", name] = match;

  const candidates: Array<{ chain: ts.Expression; at: ts.Node; owned: boolean }> = [];
  walk(source, (node) => {
    let chain: ts.Expression | undefined;
    if (ts.isPropertyAssignment(node) && propertyKeyName(node.name) === name) chain = node.initializer;
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      chain = node.initializer;
    }
    if (!chain || !unwindChain(chain).calls.some((call) => TERMINALS.has(call.name))) return;
    candidates.push({ chain, at: node, owned: ownerNames(node).some((owner) =>
      owner === router || owner === `${router}Router`) });
  });

  const found = candidates.find((candidate) => candidate.owned) ?? candidates[0];
  if (!found) return missing;

  const { root, calls } = unwindChain(found.chain);
  const terminal = [...calls].reverse().find((call) => TERMINALS.has(call.name))!;
  const base: Wrapper[] = ts.isIdentifier(root) || ts.isPropertyAccessExpression(root)
    ? [{ label: compact(root.getText()), callee: root }]
    : [];
  const middleware = calls.filter((call) => call.name === "use").flatMap((call) => call.args.flatMap(middlewareOf));

  const [handler] = terminal.args;
  if (!handler) return missing;
  return resolveValue(handler, found.at, program, [...base, ...middleware]);
}

/** Names of the variables an object property is nested in. */
function ownerNames(node: ts.Node): string[] {
  const names: string[] = [];
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) names.push(current.name.text);
  }
  return names;
}
