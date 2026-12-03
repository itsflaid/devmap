import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  buildBoundedTree,
  buildReverseGraph,
  DEFAULT_MAX_CHILDREN,
  type MapTreeNode
} from "../analyzers/graph/index.js";
import type { ProjectMap } from "../analyzers/pipeline/index.js";
import { loadSnapshot, type LoadedSnapshot } from "../cache/snapshot.js";
import { compareText } from "../utils/compare.js";
import { DevmapError } from "../utils/errors.js";
import {
  areaSummaries, buildAreaMap, buildAreaOverview, findArea, hasAreas, operationsReadingFile, operationsSection
} from "./mapAreas.js";
import { slugifyMapName } from "../utils/slug.js";
import { resolveFileTarget } from "../utils/targetResolver.js";
import {
  buildMapMarkdown,
  renderFlatList,
  renderMermaid,
  renderTree,
  type MermaidEdge
} from "../utils/mapRenderer.js";
import { output, withJsonOutput } from "../utils/output.js";

const USES_DEPTH = 2;
const USED_BY_DEPTH = 1;

export type MapOptions = {
  json?: boolean;
  projectRoot?: string;
  target?: string;
  depth?: number;
  all?: boolean;
  /**
   * Persist the map under `.devmap/maps/`. Defaults to true (CLI behavior).
   * Pass `false` to compute the map without touching the disk.
   */
  write?: boolean;
  /**
   * A snapshot the caller already loaded (long-lived front-ends cache it).
   * When set, the snapshot is not re-read and staleness is not re-scanned.
   */
  loaded?: LoadedSnapshot;
};

export type MapResult = {
  status: "ok";
  mode: "file" | "area" | "project";
  target: string;
  markdown: string;
  mermaid: string;
  /** Absent when the map was computed with `write: false`. */
  writtenPaths?: { markdown: string; mermaid: string };
  snapshot: { generatedAt: string; stale: boolean };
};

export async function mapCommand(
  target: string | undefined,
  options: MapOptions = {}
): Promise<void> {
  if (options.json) {
    await withJsonOutput(async () => {
      output.json(await runMap(target, options));
    });
    return;
  }

  const result = await runMap(target, options);
  output.section(`DevMap — map: ${result.target}`);
  if (result.snapshot.stale) {
    output.warning("Snapshot is stale: this map may not reflect the latest code.");
    output.note("Run devmap analyze --fresh, then repeat devmap map.");
  }
  output.markdown(result.markdown);
  if (result.writtenPaths) {
    output.success(`Wrote ${result.writtenPaths.markdown}`);
    output.success(`Wrote ${result.writtenPaths.mermaid}`);
  }
}

/**
 * Core map computation, shared by the CLI and other front-ends (e.g. an MCP server).
 * Never prints. Writes `.devmap/maps/*` unless `options.write === false`.
 */
export async function runMap(
  target: string | undefined,
  options: MapOptions
): Promise<MapResult> {
  const projectRoot = resolve(options.projectRoot ?? ".");
  const { snapshot, stale } = options.loaded ?? await loadSnapshot(projectRoot);

  const resolved = resolveMapTarget(snapshot, target);

  const built = resolved.mode === "file"
    ? buildFileMap(snapshot, resolved.value, options.depth, options.all)
    : resolved.mode === "area"
      ? buildAreaMap(snapshot, findArea(snapshot, resolved.value)!)
      : hasAreas(snapshot) && !options.all
        ? buildAreaOverview(snapshot)
        : buildProjectMap(snapshot, options.all);

  let writtenPaths: MapResult["writtenPaths"];
  if (options.write !== false) {
    const slug = slugifyMapName(resolved.mode === "area" ? `area-${resolved.value}` : resolved.value);
    const mapsDir = join(projectRoot, ".devmap", "maps");
    await mkdir(mapsDir, { recursive: true });

    await writeFile(join(mapsDir, `${slug}.md`), built.markdown, "utf8");
    await writeFile(join(mapsDir, `${slug}.mermaid`), `${built.mermaid}\n`, "utf8");
    writtenPaths = {
      markdown: `.devmap/maps/${slug}.md`,
      mermaid: `.devmap/maps/${slug}.mermaid`
    };
  }

  return {
    status: "ok",
    mode: resolved.mode,
    target: resolved.value,
    markdown: built.markdown,
    mermaid: built.mermaid,
    ...(writtenPaths ? { writtenPaths } : {}),
    snapshot: { generatedAt: snapshot.generatedAt, stale }
  };
}

type ResolvedTarget =
  | { mode: "file"; value: string }
  | { mode: "area"; value: string }
  | { mode: "project"; value: "project" };

function resolveMapTarget(snapshot: ProjectMap, target: string | undefined): ResolvedTarget {
  if (!target || target.trim() === "") {
    return { mode: "project", value: "project" };
  }

  const exactArea = findArea(snapshot, target, false);
  if (exactArea) {
    return { mode: "area", value: exactArea.name };
  }

  const area = findArea(snapshot, target);
  if (area) {
    return { mode: "area", value: area.name };
  }

  const fileTarget = resolveFileTarget(snapshot, target);
  if (fileTarget) {
    return fileTarget;
  }

  const names = areaSummaries(snapshot).map((candidate) => candidate.name);
  const known = names.length > 0
    ? `Areas: ${names.slice(0, 30).join(", ")}${names.length > 30 ? ", ..." : ""}.`
    : "This project has no operation map, so there are no areas.";
  throw new DevmapError(
    `"${target}" isn't a known area or file.`,
    `${known} For a file, use its path relative to the project root.`
  );
}

function buildFileMap(
  snapshot: ProjectMap,
  path: string,
  depth?: number,
  all?: boolean
): { markdown: string; mermaid: string } {
  const reverseGraph = buildReverseGraph(snapshot.fileGraph);
  const maxChildren = all ? Infinity : DEFAULT_MAX_CHILDREN;

  const usesTree = buildBoundedTree(snapshot.fileGraph, path, depth ?? USES_DEPTH, { maxChildren });
  const usedByTree = buildBoundedTree(reverseGraph, path, depth ?? USED_BY_DEPTH, { maxChildren });

  const mermaidEdges: MermaidEdge[] = [
    ...collectEdgesFromTree(path, usesTree, "forward"),
    ...collectEdgesFromTree(path, usedByTree, "reverse")
  ];

  const reading = operationsReadingFile(snapshot, path);
  return {
    markdown: buildMapMarkdown({
      title: path,
      sections: [
        { heading: "Uses", body: renderTree(usesTree) },
        { heading: "Used by", body: renderTree(usedByTree) },
        ...(reading.length > 0 ? [operationsSection(reading)] : [])
      ],
      mermaid: renderMermaid(mermaidEdges)
    }),
    mermaid: renderMermaid(mermaidEdges)
  };
}

function collectEdgesFromTree(
  root: string,
  node: MapTreeNode,
  direction: "forward" | "reverse",
  parent = root
): MermaidEdge[] {
  const edges: MermaidEdge[] = [];
  for (const child of node.children) {
    edges.push(
      direction === "forward"
        ? { from: parent, to: child.path }
        : { from: child.path, to: parent }
    );
    if (!child.isCycle) {
      edges.push(...collectEdgesFromTree(root, child, direction, child.path));
    }
  }
  return edges;
}

/** A project with no operation map: where to start, and how its folders depend on each other. */
function buildProjectMap(snapshot: ProjectMap, all?: boolean): { markdown: string; mermaid: string } {
  if (all) {
    return buildFullProjectDump(snapshot);
  }

  const folderOf = (file: string): string => {
    const parts = file.split("/");
    parts.pop();
    return parts.length === 0 ? "(root)" : parts.slice(0, 2).join("/");
  };

  const folderFiles = new Map<string, number>();
  for (const file of Object.keys(snapshot.fileIndex)) {
    const folder = folderOf(file);
    folderFiles.set(folder, (folderFiles.get(folder) ?? 0) + 1);
  }
  const folders = [...folderFiles]
    .sort((left, right) => right[1] - left[1] || compareText(left[0], right[0]))
    .slice(0, 20)
    .map(([folder, count]) => `${folder} (${count} file${count === 1 ? "" : "s"})`);

  const edgeKeys = new Set<string>();
  const mermaidEdges: MermaidEdge[] = [];
  for (const [file, dependencies] of Object.entries(snapshot.fileGraph)) {
    for (const dependency of dependencies) {
      const from = folderOf(file);
      const to = folderOf(dependency);
      const key = `${from}=>${to}`;
      if (from !== to && !edgeKeys.has(key)) {
        edgeKeys.add(key);
        mermaidEdges.push({ from, to });
      }
    }
  }

  const sections = [
    { heading: "Entry points", body: renderFlatList(snapshot.entryPoints) },
    {
      heading: "Critical files",
      body: renderFlatList(snapshot.criticalFiles.slice(0, 10).map((file) => `${file.path} (${file.reasons.join(", ")})`))
    },
    { heading: "Largest folders", body: folders.length > 0 ? renderFlatList(folders) : "(no files scanned)" },
    {
      heading: "Reading this",
      body: 'This project has no operation map (no endpoint, page, action, command or exported function was found), so it is described by files and folders. Use "devmap map <file>" for what a file uses and what uses it.'
    }
  ];

  return {
    markdown: buildMapMarkdown({ title: "Project", sections, mermaid: renderMermaid(mermaidEdges) }),
    mermaid: renderMermaid(mermaidEdges)
  };
}

function buildFullProjectDump(snapshot: ProjectMap): { markdown: string; mermaid: string } {
  const files = Object.keys(snapshot.fileGraph).sort();
  const mermaidEdges: MermaidEdge[] = [];
  const lines: string[] = [];

  for (const file of files) {
    const dependencies = snapshot.fileGraph[file] ?? [];
    lines.push(dependencies.length > 0
      ? `  - ${file} → ${dependencies.join(", ")}`
      : `  - ${file}`);
    for (const dependency of dependencies) {
      mermaidEdges.push({ from: file, to: dependency });
    }
  }

  return {
    markdown: buildMapMarkdown({
      title: "Project (full)",
      sections: [
        {
          heading: "All files",
          body: lines.length > 0 ? lines.join("\n") : "(no files scanned)"
        }
      ],
      mermaid: renderMermaid(mermaidEdges)
    }),
    mermaid: renderMermaid(mermaidEdges)
  };
}
