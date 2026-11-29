import { ts } from "ts-morph";
import type { ScannedFile } from "../analysis/index.js";
import { stringValue, unwindChain, unwrapExpression, walk } from "./astUtils.js";
import { createModuleIndex, type ModuleInfo } from "./moduleBindings.js";
import { composeMountPath } from "./routeUtils.js";

export type ExpressMount = {
  /** Full prefix within this file; empty for `app.use(router)`. */
  prefix: string;
  identifier: string;
  file: string;
  /** File declaring the mounted router, when the identifier can be followed there. */
  target?: string;
  /** Written as `app.use("/path", router)`, not reached through composition. */
  direct: boolean;
};

type Use = { prefix: string; targets: Array<{ identifier: string; base: string; required?: string }> };

const RECEIVER_NAME = /^(?:app|server|\w*[Rr]outer)$/;

/**
 * Every `.use()` that can mount a router. Routers composed inside one file are
 * flattened, so `const api = Router().use(users); app.use("/api", api)` mounts
 * `users` at `/api`.
 */
export function collectExpressMounts(
  files: ScannedFile[],
  eligible: ScannedFile[],
  graph?: Record<string, string[]>
): ExpressMount[] {
  const index = createModuleIndex(files, graph);
  const mounts: ExpressMount[] = [];

  for (const file of eligible) {
    if (!file.content.includes(".use(")) continue;
    const module = index.get(file.path);
    if (!module) continue;

    const usesByOwner = new Map<string, Use[]>();
    walk(module.source, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      if (node.expression.name.text !== "use") return;

      const owner = ownerOf(node, module);
      if (owner === undefined) return;
      const use = readUse(node, (argument) => index.stringOf(argument, module));
      if (use) usesByOwner.set(owner, [...(usesByOwner.get(owner) ?? []), use]);
    });

    const composed = new Set(
      [...usesByOwner].flatMap(([owner, uses]) =>
        uses.flatMap((use) => use.targets)
          .map((target) => target.identifier)
          .filter((name) => name !== owner && usesByOwner.has(name))
      )
    );

    const expand = (owner: string, outer: string, seen: Set<string>): void => {
      for (const use of usesByOwner.get(owner) ?? []) {
        const prefix = composeMountPath(outer, use.prefix);
        for (const target of use.targets) {
          if (composed.has(target.identifier)) {
            if (!seen.has(target.identifier)) expand(target.identifier, prefix, new Set(seen).add(target.identifier));
            continue;
          }
          const imported = module.imports.get(target.base);
          const specifier = target.required ?? imported?.specifier;
          const declared = imported ? index.resolve(file.path, target.base)?.module.path : undefined;
          const resolved = declared ?? (specifier ? index.resolveSpecifier(file.path, specifier) : undefined);
          mounts.push({
            prefix,
            identifier: target.identifier,
            file: file.path,
            direct: outer === "" && seen.size === 1 && use.prefix !== "",
            ...(resolved && resolved !== file.path ? { target: resolved } : {})
          });
        }
      }
    };

    for (const owner of usesByOwner.keys()) {
      if (!composed.has(owner)) expand(owner, "", new Set([owner]));
    }
  }

  return mounts;
}

function isRouterFactory(expression: ts.Expression): boolean {
  if (!ts.isCallExpression(expression)) return false;
  const callee = unwrapExpression(expression.expression);
  if (ts.isIdentifier(callee)) return callee.text === "Router" || callee.text === "express";
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "Router";
}

/**
 * Name the `.use()` belongs to: the receiver, or for a chain that starts at
 * `Router()` the variable (or export) holding it. `undefined` when the receiver
 * is not an app or router.
 */
function ownerOf(call: ts.CallExpression, module: ModuleInfo): string | undefined {
  const { root } = unwindChain(call);

  if (ts.isIdentifier(root)) {
    if (RECEIVER_NAME.test(root.text)) return root.text;
    const initializer = module.variables.get(root.text);
    return initializer && isRouterFactory(unwindChain(initializer).root) ? root.text : undefined;
  }
  if (!isRouterFactory(root)) return undefined;

  let current: ts.Node = call;
  while (
    ts.isPropertyAccessExpression(current.parent)
    || (ts.isCallExpression(current.parent) && current.parent.expression === current)
    || ts.isParenthesizedExpression(current.parent)
  ) {
    current = current.parent;
  }
  const holder = current.parent;
  return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : "default";
}

function readUse(
  call: ts.CallExpression,
  stringOf: (expression: ts.Expression) => string | undefined
): Use | undefined {
  const [first, ...rest] = call.arguments;
  if (!first) return undefined;

  // A template with unknown parts keeps its source text, so the mount stays visible.
  const prefix = ts.isTemplateExpression(first)
    ? stringOf(first) ?? first.getText().slice(1, -1)
    : stringValue(first) ?? (rest.length > 0 ? stringOf(first) : undefined);
  const mountsAtPath = prefix !== undefined && prefix.startsWith("/");
  if (prefix !== undefined && !mountsAtPath && !ts.isTemplateExpression(first)) return undefined;

  // With a path, the router is the last argument and the others are middleware.
  const candidates = prefix === undefined ? [...call.arguments] : rest.slice(-1);
  const targets: Use["targets"] = [];
  for (const candidate of candidates) {
    const node = unwrapExpression(candidate);
    if (ts.isIdentifier(node)) {
      targets.push({ identifier: node.text, base: node.text });
    } else if (ts.isPropertyAccessExpression(node)) {
      let base: ts.Expression = node;
      while (ts.isPropertyAccessExpression(base)) base = base.expression;
      if (ts.isIdentifier(base)) targets.push({ identifier: node.name.text, base: base.text });
    } else if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === "require"
    ) {
      const required = stringValue(node.arguments[0]);
      if (required) targets.push({ identifier: required, base: required, required });
    }
  }

  return targets.length > 0 ? { prefix: prefix ?? "", targets } : undefined;
}
