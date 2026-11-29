import { posix } from "node:path";
import { ts } from "ts-morph";
import { propertyKeyName, unwrapExpression, walk } from "../detectors/astUtils.js";
import type { RouteInfo } from "../detectors/index.js";
import type { Entry } from "./facts.js";
import {
  dynamicImportExports,
  moduleExports,
  resolveValue,
  stringConstant,
  suffixScore,
  valueOf,
  type Resolved
} from "./handlers.js";
import { declarationsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";

/** What runs when a page is opened, and the form actions that belong to it. */

export type ResolvedPage = {
  page: Resolved;
  /** Files whose presence in an import chain means "this page". */
  anchors: string[];
  actions: Array<{ path: string; resolved: Resolved }>;
};

const SCRIPT_EXTENSIONS = ["tsx", "ts", "jsx", "js"];
const ACTION_EXPORTS = ["action", "clientAction"];
const COMPONENT_KEYS = new Set(["element", "component", "Component", "lazy", "loadComponent", "loadChildren", "loader"]);

export function resolvePage(route: RouteInfo, program: SourceProgram, sharedFile: boolean): ResolvedPage {
  const source = program.get(route.file);
  const result: ResolvedPage = {
    page: { file: route.file, entries: [], wrappers: [], gaps: [] },
    anchors: [route.file],
    actions: []
  };
  // A template without a script has no source, but its sibling files still run.
  if (!source) {
    addSvelteKitFiles(route, program, result);
    return result;
  }

  // A route table lists many pages in one file, so only the named component counts.
  if (sharedFile) {
    const component = componentFor(source, route.path, program);
    if (!component) {
      result.page.gaps.push("page component not resolved");
      result.anchors = [];
      return result;
    }
    result.page = { ...component.resolved, wrappers: [], gaps: [] };
    result.anchors = component.files;
    return result;
  }

  const actions = ownActions(source, program);
  result.actions = actions.map((declaration) => ({
    path: route.path,
    resolved: resolveValue(valueOf(declaration), declaration, program)
  }));
  result.page.entries.push({
    node: source,
    exclude: actions.map((declaration) =>
      ts.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration)
  });

  addSvelteKitFiles(route, program, result);
  result.page.entries.push(...nextLayouts(route.file, program));
  return result;
}

/** Remix and React Router `action` exports declared in the page file. */
function ownActions(source: ts.SourceFile, program: SourceProgram): ts.Declaration[] {
  const exports = moduleExports(source, program);
  return ACTION_EXPORTS.flatMap((name) => {
    const declaration = exports.get(name);
    return declaration && declaration.getSourceFile() === source ? [declaration] : [];
  });
}

/** `load` and `actions` live beside `+page.svelte`, and layouts above it also load. */
function addSvelteKitFiles(route: RouteInfo, program: SourceProgram, result: ResolvedPage): void {
  if (!route.file.endsWith("+page.svelte")) return;
  const folder = posix.dirname(route.file);

  for (const name of ["+page.server", "+page"]) {
    const sibling = firstSource(`${folder}/${name}`, program);
    if (!sibling) continue;
    result.anchors.push(program.pathOf(sibling));
    const exports = moduleExports(sibling, program);
    const load = exports.get("load");
    if (load) result.page.entries.push({ node: valueOf(load) });

    const actions = exports.get("actions");
    const object = actions ? valueOf(actions) : undefined;
    const literal = object && ts.isExpression(object) ? unwrapExpression(object) : undefined;
    if (!literal || !ts.isObjectLiteralExpression(literal)) continue;
    for (const property of literal.properties) {
      const key = property.name ? propertyKeyName(property.name) : undefined;
      if (key === undefined) continue;
      result.actions.push({
        path: `${route.path}?/${key}`,
        resolved: resolveValue(property, property, program)
      });
    }
  }

  const routesAt = route.file.lastIndexOf("src/routes");
  if (routesAt === -1) return;
  const root = route.file.slice(0, routesAt + "src/routes".length);
  for (const directory of ancestors(root, folder)) {
    for (const name of ["+layout.server", "+layout"]) {
      const layout = firstSource(`${directory}/${name}`, program);
      const load = layout ? moduleExports(layout, program).get("load") : undefined;
      if (load) {
        result.page.entries.push({
          node: valueOf(load),
          wrapper: `layout ${posix.relative(root, directory) || "(root)"}`
        });
      }
    }
  }
}

/** Next App Router layouts wrap the page and often check the session. */
function nextLayouts(file: string, program: SourceProgram): Entry[] {
  const match = /^((?:.*?\/)?app)\/(?:.*\/)?page\.[jt]sx?$/.exec(file);
  if (!match) return [];
  const root = match[1];

  return ancestors(root, posix.dirname(file)).flatMap((directory) => {
    const layout = firstSource(`${directory}/layout`, program);
    const component = layout ? moduleExports(layout, program).get("default") : undefined;
    if (!component) return [];
    const wrapper = `layout ${posix.relative(root, directory) || "(root)"}`;
    return [{ node: valueOf(component), wrapper }];
  });
}

/** `root`, then every folder on the way down to `folder`. */
function ancestors(root: string, folder: string): string[] {
  const below = posix.relative(root, folder).split("/").filter(Boolean);
  return [root, ...below.map((_, index) => posix.join(root, ...below.slice(0, index + 1)))];
}

function firstSource(stem: string, program: SourceProgram): ts.SourceFile | undefined {
  for (const extension of SCRIPT_EXTENSIONS) {
    const source = program.get(`${stem}.${extension}`);
    if (source) return source;
  }
  return undefined;
}

/** The component a route table names for `path`: JSX `<Route>` or a route object. */
function componentFor(
  source: ts.SourceFile,
  path: string,
  program: SourceProgram
): { resolved: Pick<Resolved, "file" | "line" | "entries">; files: string[] } | undefined {
  let best: { score: number; values: ts.Node[]; at: ts.Node } | undefined;
  const offer = (literal: string, values: ts.Node[], at: ts.Node) => {
    const score = suffixScore(path, literal);
    if (score !== undefined && values.length > 0 && (!best || score > best.score)) {
      best = { score, values, at };
    }
  };

  walk(source, (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      let literal: string | undefined;
      const values: ts.Node[] = [];
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name)) continue;
        const initializer = attribute.initializer;
        const value = initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
        if (attribute.name.text === "path" && value) literal = stringConstant(value as ts.Expression, program);
        else if (COMPONENT_KEYS.has(attribute.name.text) && value) values.push(value);
      }
      if (literal !== undefined) offer(literal, values, node);
    } else if (ts.isObjectLiteralExpression(node)) {
      let literal: string | undefined;
      const values: ts.Node[] = [];
      for (const property of node.properties) {
        const key = property.name ? propertyKeyName(property.name) : undefined;
        if (key === "path" && ts.isPropertyAssignment(property)) {
          literal = stringConstant(property.initializer, program);
        } else if (key && COMPONENT_KEYS.has(key)) {
          if (ts.isPropertyAssignment(property)) values.push(property.initializer);
          else values.push(property);
        }
      }
      if (literal !== undefined) offer(literal, values, node);
    }
  });

  if (!best) return undefined;
  const nodes = best.values.flatMap((value) => componentNodes(value, program));
  if (nodes.length === 0) return undefined;
  const files = [...new Set(nodes.map((node) => program.pathOf(node)))];
  const [first] = nodes;
  return {
    resolved: { file: program.pathOf(first), line: program.lineOf(first), entries: nodes.map((node) => ({ node })) },
    files
  };
}

/** Functions behind a component value: a name, `<X />`, or a lazy import. */
function componentNodes(value: ts.Node, program: SourceProgram): ts.Node[] {
  const imported = dynamicImportExports(value, program);
  if (imported) {
    let named: string | undefined;
    walk(value, (node) => {
      if (ts.isPropertyAccessExpression(node) && imported.has(node.name.text)) named = node.name.text;
    });
    const declaration = imported.get(named ?? "default");
    return declaration ? expandDeclaration(declaration, program) : [];
  }

  if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) || ts.isShorthandPropertyAssignment(value)) {
    return declarationsOf(value, program).flatMap((declaration) => expandDeclaration(declaration, program));
  }

  const tags: ts.Node[] = [];
  walk(value, (node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && ts.isIdentifier(node.tagName)
      && /^[A-Z]/.test(node.tagName.text)
    ) {
      tags.push(...declarationsOf(node.tagName, program).flatMap((declaration) =>
        expandDeclaration(declaration, program)));
    }
  });
  if (tags.length > 0) return tags;
  return ts.isFunctionLike(value) ? [value] : [];
}

function expandDeclaration(declaration: ts.Node, program: SourceProgram): ts.Node[] {
  // Angular components are classes.
  if (ts.isClassDeclaration(declaration)) return [...declaration.members];
  const value = valueOf(declaration);
  const imported = dynamicImportExports(value, program);
  if (imported && value !== declaration) {
    const component = imported.get("default");
    return component ? [valueOf(component)] : [];
  }
  return [value];
}
