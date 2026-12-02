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
const FEATURE_MAP_DEPTH = 4;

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
  mode: "file" | "feature" | "area" | "project";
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
      : resolved.mode === "feature"
        ? buildFeatureMap(snapshot, resolved.value, options.depth, options.all)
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
  | { mode: "feature"; value: string }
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

  const feature = snapshot.features.find(
    (candidate) => candidate.name.toLowerCase() === target.toLowerCase()
  );
  if (feature) {
    return { mode: "feature", value: feature.name };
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
    : `Known features: ${snapshot.features.map((f) => f.name).join(", ") || "(none detected)"}.`;
  throw new DevmapError(
    `"${target}" isn't a known area, feature or file.`,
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

function buildFeatureMap(
  snapshot: ProjectMap,
  name: string,
  depth?: number,
  all?: boolean
): { markdown: string; mermaid: string } {
  const feature = snapshot.features.find((candidate) => candidate.name === name);
  if (!feature) {
    throw new DevmapError(`Feature "${name}" not found in the current snapshot.`);
  }

  const featureFiles = new Set(feature.files);
  const reverseGraph = buildReverseGraph(snapshot.fileGraph);
  const root = feature.entryPoint ?? feature.files[0];
  const maxChildren = all ? Infinity : DEFAULT_MAX_CHILDREN;
  const listCap = all ? Infinity : DEFAULT_MAX_CHILDREN;

  const internalTree = root
    ? buildBoundedTree(snapshot.fileGraph, root, depth ?? FEATURE_MAP_DEPTH, {
        filter: (path) => featureFiles.has(path),
        maxChildren
      })
    : { path: name, children: [], isCycle: false };

  const reached = new Set<string>();
  if (root) collectTreePaths(internalTree, reached);
  const unreached = feature.files.filter((path) => path !== root && !reached.has(path));

  const externalDependencies = new Set<string>();
  for (const file of feature.files) {
    for (const dependency of snapshot.fileGraph[file] ?? []) {
      if (!featureFiles.has(dependency)) externalDependencies.add(dependency);
    }
  }

  const externalDependents = new Set<string>();
  for (const file of feature.files) {
    for (const dependent of reverseGraph[file] ?? []) {
      if (!featureFiles.has(dependent)) externalDependents.add(dependent);
    }
  }

  // Cap the drawn edges to the same (possibly truncated) file set as the flat
  // lists below, or the mermaid diagram stays huge after the text is capped.
  const shownDependencies = Number.isFinite(listCap)
    ? new Set([...externalDependencies].slice(0, listCap))
    : externalDependencies;
  const shownDependents = Number.isFinite(listCap)
    ? new Set([...externalDependents].slice(0, listCap))
    : externalDependents;

  const dependencyEdges: MermaidEdge[] = [];
  for (const file of feature.files) {
    for (const dependency of snapshot.fileGraph[file] ?? []) {
      if (shownDependencies.has(dependency)) dependencyEdges.push({ from: file, to: dependency });
    }
  }

  const dependentEdges: MermaidEdge[] = [];
  for (const file of feature.files) {
    for (const dependent of reverseGraph[file] ?? []) {
      if (shownDependents.has(dependent)) dependentEdges.push({ from: dependent, to: file });
    }
  }

  const internalEdges = root ? collectEdgesFromTree(root, internalTree, "forward") : [];
  const mermaidEdges = [...internalEdges, ...dependencyEdges, ...dependentEdges];

  const sections = [
    {
      heading: "Internal structure",
      body: root ? `${root}\n${renderTree(internalTree)}` : renderTree(internalTree)
    }
  ];
  if (unreached.length > 0) {
    sections.push({
      heading: "Other files in this feature",
      body: renderFlatList(unreached, { cap: listCap })
    });
  }
  sections.push(
    {
      heading: "Depends on (outside this feature)",
      body: renderFlatList([...externalDependencies], { cap: listCap })
    },
    {
      heading: "Used by (outside this feature)",
      body: renderFlatList([...externalDependents], { cap: listCap })
    }
  );

  return {
    markdown: buildMapMarkdown({ title: name, sections, mermaid: renderMermaid(mermaidEdges) }),
    mermaid: renderMermaid(mermaidEdges)
  };
}

function collectTreePaths(node: MapTreeNode, into: Set<string>): void {
  into.add(node.path);
  if (!node.isCycle) {
    for (const child of node.children) collectTreePaths(child, into);
  }
}

function buildProjectMap(snapshot: ProjectMap, all?: boolean): { markdown: string; mermaid: string } {
  if (all) {
    return buildFullProjectDump(snapshot);
  }

  const features = snapshot.features;
  const fileToFeature = new Map<string, string>();
  for (const feature of features) {
    for (const file of feature.files) {
      if (!fileToFeature.has(file)) fileToFeature.set(file, feature.name);
    }
  }

  const featureSummaries = features.map(
    (feature) => `${feature.name} (${feature.files.length} file${feature.files.length === 1 ? "" : "s"})`
  );

  const crossFeatureEdgeKeys = new Set<string>();
  const mermaidEdges: MermaidEdge[] = [];
  for (const feature of features) {
    for (const file of feature.files) {
      for (const dependency of snapshot.fileGraph[file] ?? []) {
        const dependencyFeature = fileToFeature.get(dependency);
        if (dependencyFeature && dependencyFeature !== feature.name) {
          const key = `${feature.name}=>${dependencyFeature}`;
          if (!crossFeatureEdgeKeys.has(key)) {
            crossFeatureEdgeKeys.add(key);
            mermaidEdges.push({ from: feature.name, to: dependencyFeature });
          }
        }
      }
    }
  }

  const relationshipLines = [...crossFeatureEdgeKeys].map((key) => {
    const [from, to] = key.split("=>");
    return `  - ${from} → ${to}`;
  });

  const totalFiles = Object.keys(snapshot.fileIndex).length;
  const mappedFiles = fileToFeature.size;
  const coverageNote = totalFiles > 0
    ? `${mappedFiles} of ${totalFiles} files belong to a detected feature. The rest (config, infra, tests, etc.) aren't shown here — use "devmap map <file>" for any specific file.`
    : "(no files scanned)";

  const sections = [
    {
      heading: "Features",
      body: featureSummaries.length > 0 ? renderFlatList(featureSummaries) : "(none detected)"
    },
    {
      heading: "Feature relationships",
      body: relationshipLines.length > 0
        ? relationshipLines.join("\n")
        : "(no cross-feature dependencies detected)"
    },
    { heading: "Entry points", body: renderFlatList(snapshot.entryPoints) },
    { heading: "Coverage", body: coverageNote }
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
