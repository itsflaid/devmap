import { posix } from "node:path";
import type { FileGraph } from "../graph/index.js";
import { compareText } from "../../utils/compare.js";

/**
 * What each page is made of, read from imports. An import is not proof that a
 * component is shown, so callers word this as use rather than rendering.
 */
export type UiGraph = {
  /** Page path to the files it starts from: its own files and the layouts around it. */
  pages: Record<string, string[]>;
  /** Imports between the files those reach, barrels resolved to the declaring file. */
  imports: FileGraph;
};

export type UiNode = { file: string; depth: number };

export type UiFile = {
  file: string;
  imports: string[];
  usedBy: string[];
  pages: string[];
};

const COMPONENT = /\.(?:svelte|vue|astro|tsx|jsx)$|\.component\.ts$/;
const BARREL = /(?:^|\/)index\.[jt]s$/;
const TREE_DEPTH = 3;

export const isComponent = (file: string): boolean => COMPONENT.test(file);

export function buildUiGraph(anchors: Map<string, string[]>, imports: FileGraph, paths: string[]): UiGraph | undefined {
  const known = new Set(paths);
  const roots = new Map<string, Set<string>>();
  for (const [file, pages] of anchors) {
    for (const page of pages) {
      const files = roots.get(page) ?? new Set<string>();
      roots.set(page, files);
      for (const root of [...layoutsOf(file, known), file]) files.add(root);
    }
  }
  if (roots.size === 0) return undefined;

  const reached: FileGraph = {};
  const queue = [...roots.values()].flatMap((files) => [...files]);
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (reached[file]) continue;
    reached[file] = [...(imports[file] ?? [])].sort(compareText);
    queue.push(...reached[file]);
  }

  return {
    pages: Object.fromEntries([...roots]
      .sort(([left], [right]) => compareText(left, right))
      .map(([page, files]) => [page, [...files]])),
    imports: Object.fromEntries(Object.entries(reached).sort(([left], [right]) => compareText(left, right)))
  };
}

/** SvelteKit and Next App Router wrap a page in every layout above it, outermost first. */
function layoutsOf(file: string, known: Set<string>): string[] {
  const svelte = /^((?:.*\/)?src\/routes)(?:\/|$)/.exec(file);
  const next = /^((?:.*?\/)?app)\/(?:.*\/)?page\.[jt]sx?$/.exec(file);
  const root = posix.basename(file).startsWith("+page") ? svelte?.[1] : next?.[1];
  if (!root) return [];
  const names = svelte && posix.basename(file).startsWith("+page")
    ? ["+layout.svelte", "+layout.ts", "+layout.js", "+layout.server.ts", "+layout.server.js"]
    : ["layout.tsx", "layout.jsx", "layout.js"];
  const below = posix.relative(root, posix.dirname(file)).split("/").filter(Boolean);
  return [root, ...below.map((_, index) => posix.join(root, ...below.slice(0, index + 1)))]
    .flatMap((directory) => names.map((name) => `${directory}/${name}`))
    .filter((candidate) => known.has(candidate));
}

/** Components of a page in import order of depth; each is listed once, where first met. */
export function componentTree(ui: UiGraph, page: string): UiNode[] {
  const roots = ui.pages[page] ?? [];
  const seen = new Set(roots);
  const nodes: UiNode[] = [];
  // A barrel still here was imported whole, so its components sit at the importer's level.
  const through = (file: string, barrels = new Set<string>()): string[] => (ui.imports[file] ?? []).flatMap((child) => {
    if (!BARREL.test(child)) return [child];
    if (barrels.has(child)) return [];
    return through(child, barrels.add(child));
  });
  const visit = (file: string, depth: number) => {
    const children = [...new Set(through(file))].filter((child) => isComponent(child) && !seen.has(child));
    // Claimed before descending, so a direct import stays at its own level.
    for (const child of children) seen.add(child);
    for (const child of children) {
      nodes.push({ file: child, depth });
      if (depth < TREE_DEPTH) visit(child, depth + 1);
    }
  };
  for (const root of roots) visit(root, 1);
  return nodes;
}

/** Project modules a page reaches that are not components: data, stores, helpers. */
export function pageModules(ui: UiGraph, page: string): string[] {
  return [...reach(ui, ui.pages[page] ?? [])]
    .filter((file) => !isComponent(file) && !/(?:^|\/)\+(?:page|layout)(?:\.server)?\.[jt]s$/.test(file))
    .sort(compareText);
}

function reach(ui: UiGraph, roots: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...(ui.imports[file] ?? []));
  }
  return seen;
}

export function describeUiFile(ui: UiGraph, file: string): UiFile {
  return {
    file,
    imports: ui.imports[file] ?? [],
    usedBy: Object.keys(ui.imports).filter((importer) => ui.imports[importer]!.includes(file)),
    pages: Object.keys(ui.pages).filter((page) => reach(ui, ui.pages[page]!).has(file))
  };
}

/** Files a target names: by path or path ending, else by component name (`Hero`). */
export function findUiFiles(ui: UiGraph, target: string): string[] {
  const query = target.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (query === "") return [];
  const files = Object.keys(ui.imports);
  const byPath = files.filter((file) => file.toLowerCase() === query || file.toLowerCase().endsWith(`/${query}`));
  if (byPath.length > 0) return byPath;
  return files.filter((file) =>
    isComponent(file) && posix.basename(file).toLowerCase().split(".")[0] === query);
}
