import { output, type Spinner } from "../../utils/output.js";
import { hashContent } from "../../cache/fileHash.js";
import { DEVMAP_VERSION } from "../../utils/packageMetadata.js";
import { REASON_TAGS } from "./reasonTags.js";
import { detectCoverageWarnings } from "./coverageWarnings.js";
import { analyzeFiles } from "./analyzerRegistry.js";
import { allFrameworks, detectProjectMetadata, type ProjectMetadata } from "./projectMetadata.js";
import {
  detectDatabase, type DatabaseInfo,
  summarizeFrameworks, type Framework,
  detectRoutes, type RouteInfo,
  detectExternalServices,
  detectCapabilities, type CapabilityInfo,
} from "../detectors/index.js";
import {
  buildDependencyGraph, countReferences,
  createImportResolver,
  detectEntryPoints,
  isArchitectureSource,
  isTestPath,
  loadAliasMappings,
  manifestEntryPoints,
  readPackageManifests,
  type DependencyGraphDiagnostics,
} from "../graph/index.js";
import {
  scanFiles,
  MAX_READ_BYTES,
  parseJsonText,
  extractEntities,
  type ScannedFile,
  type EntityGraph,
  type FileAnalysis,
  type SymbolInfo,
} from "../analysis/index.js";
import {
  inferDomain,
  buildDomainInferenceInput,
  classifyOwnershipTopology,
  groundDomain,
  type DomainInferenceResult,
  type OwnershipPattern,
} from "../inference/index.js";
import { buildOperationMap, type OperationMap } from "../operations/index.js";
import { compareText } from "../../utils/compare.js";

/** 2: no `features`, `flows` or `featureRefs`; `changeImpact.impacts` lists operation ids. */
export const SNAPSHOT_SCHEMA_VERSION = "2";

export type FileScope =
  | "api"
  | "ui"
  | "database"
  | "config"
  | "service"
  | "cli"
  | "test"
  | "docs"
  | "unknown";

export type FileIndexEntry = {
  analyzer: string;
  analysisConfidence: "high" | "medium" | "low";
  hash: string;
  imports: string[];
  exportedSymbols: string[];
  symbols: SymbolInfo[];
  topFunctions: Array<{
    name: string;
    kind: "function" | "const" | "class" | "method";
    line: number;
    exported: boolean;
    async: boolean;
  }>;
  lines: number;
  purpose?: string;
  scope: FileScope;
  searchTerms: string[];
  importance: number;
};

export type ProjectMap = {
  version: string;
  generatedAt: string;
  agentInstructions: {
    navigationPolicy: "index-first";
    defaultMode: "operation-map-first" | "file-index-first";
    maxInitialFiles: number;
    missingSnapshotAction: "run-devmap-analyze";
    staleSnapshotAction: "run-devmap-analyze-fresh";
    fallbackRule: string;
  };
  fingerprint: string;
  projectRoot: string;
  framework: Framework;
  project: ProjectMetadata;
  stats: {
    // Schema v1 only tracks files returned by scanFiles(), after ignore filtering.
    totalFiles: number;
    relevantFiles: number;
    totalLines: number;
  };
  entryPoints: string[];
  criticalFiles: Array<{
    path: string;
    referencedBy: number;
    score: number;
    reasons: string[];
  }>;
  routes: RouteInfo[];
  apiRoutes: RouteInfo[];
  /** What each route and server action does; absent in older snapshots. */
  operations?: OperationMap;
  externalServices: string[];
  database?: DatabaseInfo;
  entityGraph?: EntityGraph;
  capabilities?: CapabilityInfo[];
  /** AI-inferred domain; present only when inference succeeded and was grounded. */
  domain?: DomainInferenceResult;
  /** Who owns the data, read from the entity graph (static, never from AI). */
  ownership?: {
    pattern: OwnershipPattern;
    crossUserFields: string[];
  };
  onboarding: {
    recommendedPath: string[];
  };
  changeImpact: Record<string, {
    /** Operations whose handler lives in the file. */
    impacts: string[];
    dependents: string[];
  }>;
  warnings?: string[];
  /** Structured diagnostics from the analysis pipeline. */
  diagnostics?: DependencyGraphDiagnostics;
  dependencies: Record<string, string[]>;
  /** Resolved file-to-file imports (project-relative paths); `dependencies` holds package.json npm names. */
  fileGraph: Record<string, string[]>;
  ai?: {
    architecture: string;
    model: string;
    generatedAt: string;
    usage?: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
    };
  };
  fileIndex: Record<string, FileIndexEntry>;
};

export async function createProjectMap(
  projectRoot: string,
  /** Enables domain inference; without it only static analysis runs. Injected to stay independent of the AI provider. */
  callAI?: (prompt: string) => Promise<string>
): Promise<ProjectMap> {
  let activeSpinner: Spinner | undefined;

  try {
    activeSpinner = output.spinner(`Scanning ${projectRoot}`);
    const files = await scanFiles(projectRoot);
    activeSpinner.succeed(`Scanned ${files.length} files`);

    activeSpinner = output.spinner("Analyzing files");
    const analyses = await analyzeFiles(files);
    activeSpinner.succeed(`Analyzed ${files.length} files`);

    activeSpinner = output.spinner("Mapping dependencies");
    const aliasMappings = await loadAliasMappings(projectRoot);
    const { graph, diagnostics: graphDiagnostics } = buildDependencyGraph(files, analyses, aliasMappings);
    const references = countReferences(graph);
    const { frameworks, detectedFrameworks } = summarizeFrameworks(files);
    const detectedFramework: Framework = frameworks[0] ?? "unknown";
    const project = detectProjectMetadata(
      projectRoot,
      detectedFramework,
      files,
      frameworks,
      detectedFrameworks
    );
    const framework = project.framework;
    const manifestEntries = manifestEntryPoints(readPackageManifests(files), new Set(files.map((file) => file.path)));
    const entryPoints = detectEntryPoints(graph, manifestEntries);
    const routes = detectRoutes(files, project.frameworks, graph);
    const database = detectDatabase(files);
    activeSpinner.succeed("Dependencies mapped");

    activeSpinner = output.spinner("Extracting entities");
    const entityGraph = extractEntities(files, routes);

    const capabilities = detectCapabilities(routes, entityGraph);

    activeSpinner = output.spinner("Mapping operations");
    let operations: OperationMap | undefined;
    const operationWarnings: string[] = [];
    try {
      operations = buildOperationMap({
        files,
        routes,
        graph,
        resolve: createImportResolver(files, aliasMappings),
        prismaModels: entityGraph.source === "prisma" ? entityGraph.entityNames : [],
        prismaRelations: entityGraph.source === "prisma"
          ? entityGraph.entities.flatMap((entity) => entity.fields
            .filter((field) => field.isRelation)
            .map((field) => ({ model: entity.name, field: field.name, target: field.type })))
          : [],
        libraryEntries: manifestEntries.filter((entry) => entry.kind === "main").map((entry) => entry.path)
      });
      activeSpinner.succeed(`Mapped ${operations.operations.length} operations`);
    } catch (error) {
      operationWarnings.push(
        `The operation map could not be built: ${error instanceof Error ? error.message : String(error)}`
      );
      activeSpinner.succeed("Operation map skipped");
    }

    // Domain inference sends structured metadata only; if it fails or is absent the static map stays complete.
    let domain: DomainInferenceResult | undefined;
    const domainWarnings: string[] = [];
    const areaNames = [...new Set((operations?.operations ?? []).map((operation) => operation.area ?? "").filter(Boolean))];
    if (callAI) {
      activeSpinner = output.spinner("Inferring domain with AI");
      const inferenceInput = buildDomainInferenceInput(
        entityGraph,
        capabilities,
        areaNames,
        framework,
        routes.length
      );
      const result = await inferDomain(inferenceInput, callAI, projectRoot);
      const grounding = result
        ? groundDomain(result, {
          projectName: project.name,
          entityNames: entityGraph.entityNames,
          areaNames,
          routePaths: routes.map((route) => route.path),
          capabilityKinds: capabilities.map((capability) => capability.kind)
        })
        : undefined;
      if (result && grounding && !grounding.grounded) {
        domainWarnings.push(
          `AI domain "${result.domain}" was ignored: no entity, route or area in the project supports it.`
        );
      } else if (result) {
        domain = result;
      }
      activeSpinner.succeed(
        domain ? `Domain inferred: ${domain.domain}`
          : domainWarnings.length > 0 ? "Domain inference rejected: not supported by the project"
            : "Domain inference skipped"
      );
    }

    activeSpinner = output.spinner("Building project index");
    const criticalFiles = rankCriticalFiles(files, analyses, references, entryPoints);
    const fileIndex = Object.fromEntries(files.map((file) => [
      file.path,
      createFileIndexEntry(
        file,
        analyses[file.path],
        graph[file.path] ?? [],
        references,
        entryPoints,
        criticalFiles
      )
    ]));

    activeSpinner.succeed("Project index built");

    return {
      version: SNAPSHOT_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      agentInstructions: createAgentInstructions((operations?.operations.length ?? 0) > 0),
      fingerprint: createProjectFingerprint(files),
      projectRoot,
      framework,
      project,
      stats: {
        totalFiles: files.length,
        relevantFiles: files.length,
        totalLines: files.reduce((sum, file) => sum + file.lines, 0)
      },
      entryPoints,
      criticalFiles,
      routes,
      apiRoutes: routes.filter((route) => route.kind === "api"),
      ...(operations ? { operations } : {}),
      externalServices: detectExternalServices(files),
      ...(database ? { database } : {}),
      ...(entityGraph.source !== "empty" ? { entityGraph } : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      ...(domain ? { domain } : {}),
      ...(entityGraph.source !== "empty" ? { ownership: ownershipOf(entityGraph) } : {}),
      onboarding: {
        recommendedPath: buildOnboardingPath(files, entryPoints, criticalFiles, fileIndex)
      },
      changeImpact: buildChangeImpact(fileIndex, operations, graph),
      warnings: [
        ...detectAnalysisWarnings(files, entryPoints, criticalFiles),
        ...detectCoverageWarnings(files, allFrameworks(project), routes),
        ...operationWarnings,
        ...domainWarnings
      ],
      ...(graphDiagnostics.unresolvedAliases.length > 0 || graphDiagnostics.parserFallbacks.length > 0
        ? { diagnostics: graphDiagnostics }
        : {}),
      dependencies: readPackageDependencies(files),
      fileGraph: graph,
      fileIndex
    };
  } catch (error) {
    activeSpinner?.fail();
    throw error;
  }
}

function ownershipOf(entityGraph: EntityGraph): NonNullable<ProjectMap["ownership"]> {
  const { pattern, crossUserFields } = classifyOwnershipTopology(entityGraph, entityGraph.relations);
  return { pattern, crossUserFields: crossUserFields.slice(0, 5) };
}

function createAgentInstructions(hasOperations: boolean): ProjectMap["agentInstructions"] {
  return {
    navigationPolicy: "index-first",
    defaultMode: hasOperations ? "operation-map-first" : "file-index-first",
    maxInitialFiles: 3,
    missingSnapshotAction: "run-devmap-analyze",
    staleSnapshotAction: "run-devmap-analyze-fresh",
    fallbackRule: hasOperations
      ? "Ask the operation map first (devmap trace, devmap data), then index.json and the area files. Read snapshot.json only when those are insufficient; inspect extra source only when exact implementation is required."
      : "Read snapshot.json only when index.json is insufficient; inspect extra source only when exact implementation is required."
  };
}

// An unread file still has to change the fingerprint when it grows or shrinks.
function contentHash(file: ScannedFile): string {
  return hashContent(file.oversize ? `oversize:${file.size}` : file.content);
}

export function createProjectFingerprint(files: ScannedFile[]): string {
  const entries = files
    .map((file) => [file.path, contentHash(file)] as const)
    // Plain code-unit order: localeCompare would change the fingerprint of an
    // unchanged project when the machine locale differs.
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, hash]) => `${path}:${hash}`);

  // The analyzer version is part of the fingerprint, so a snapshot written by an
  // older DevMap is regenerated instead of being reused as "unchanged".
  return hashContent([`devmap@${DEVMAP_VERSION}`, ...entries].join("\n"));
}

function rankCriticalFiles(
  files: ScannedFile[],
  analyses: Record<string, FileAnalysis>,
  references: Record<string, number>,
  entryPoints: string[]
): ProjectMap["criticalFiles"] {
  const entryPointSet = new Set(entryPoints);

  return files
    .filter((file) =>
      isArchitectureSource(file.path) && /\.[cm]?[jt]sx?$|\.prisma$|\.vue$|\.svelte$|\.astro$/.test(file.path)
    )
    .filter((file) => !isExcludedFromRanking(file.path))
    .map((file) => {
      const referencedBy = references[file.path] ?? 0;
      const reasons: string[] = [];
      let score = referencedBy * 3;

      if (referencedBy > 0) {
        reasons.push(`imported by ${referencedBy} file${referencedBy === 1 ? "" : "s"}`);
      }

      if (entryPointSet.has(file.path)) {
        score += 12;
        reasons.push("application entry point");
      }

      const executionBonus = calculateExecutionResponsibilityBonus(file.path, analyses[file.path]);
      if (executionBonus > 0) {
        score += executionBonus;
        reasons.push(REASON_TAGS.CORE_EXECUTION_RESPONSIBILITY);
      }

      if (/(^|\/)(types?|constants?)\.[cm]?[jt]sx?$/.test(file.path)) {
        score = Math.max(0, score - 8);
      }

      if (/(^|\/)(auth|session|db|database|middleware|schema|config)([./-]|$)/i.test(file.path)) {
        score += 3;
        reasons.push(REASON_TAGS.CORE_PROJECT_CONCERN);
      }

      if (/(^|\/)(page|layout|route|server|app|main|index)\.[cm]?[jt]sx?$/.test(file.path)) {
        score += 2;
        reasons.push("framework convention");
      }

      return { path: file.path, referencedBy, score, reasons };
    })
    .filter((file) => file.score > 0)
    .sort((left, right) => right.score - left.score || compareText(left.path, right.path))
    .slice(0, 10);
}

/**
 * Files that run or coordinate the program rather than hold data: named for
 * that job (router, controller, orchestrator, engine, dispatcher, scheduler,
 * pipeline, registry, kernel), a CLI's command handlers, or a file that pulls
 * together many of the project's own modules, which is what an orchestrator
 * looks like whatever it is called.
 */
const EXECUTION_NAME = /(^|\/)(router|controller|orchestrator|engine|dispatcher|scheduler|pipeline|registry|kernel)\.[cm]?[jt]sx?$/i;
const ORCHESTRATION_FAN_OUT = 8;

function calculateExecutionResponsibilityBonus(path: string, analysis?: FileAnalysis): number {
  if (EXECUTION_NAME.test(path) || /(^|\/)commands?\/[^/]+\.[cm]?[jt]sx?$/i.test(path)) return 16;
  if (!analysis || /(^|\/)index\.[cm]?[jt]sx?$/.test(path)) return 0;

  const localImports = new Set(analysis.imports.filter((specifier) => /^(?:\.|@\/|~\/)/.test(specifier)));
  return localImports.size >= ORCHESTRATION_FAN_OUT ? 12 : 0;
}

function readPackageDependencies(files: ScannedFile[]): Record<string, string[]> {
  const packageJson = files.find((file) => file.path === "package.json");
  if (!packageJson) {
    return {};
  }

  try {
    const parsed = parseJsonText(packageJson.content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    return {
      dependencies: Object.keys(parsed.dependencies ?? {}).sort(),
      devDependencies: Object.keys(parsed.devDependencies ?? {}).sort()
    };
  } catch {
    return {};
  }
}

function createFileIndexEntry(
  file: ScannedFile,
  analysis: FileAnalysis,
  imports: string[],
  references: Record<string, number>,
  entryPoints: string[],
  criticalFiles: ProjectMap["criticalFiles"]
): FileIndexEntry {
  const topFunctions = analysis.topFunctions;
  const exportedSymbols = analysis.exports;
  const scope = classifyFileScope(file, exportedSymbols, imports);
  const criticalFile = criticalFiles.find((item) => item.path === file.path);
  const importance = calculateImportance(
    file.path,
    references[file.path] ?? 0,
    entryPoints.includes(file.path),
    criticalFile?.score ?? 0,
    scope,
    exportedSymbols,
    topFunctions
  );
  const searchTerms = buildFileSearchTerms(file.path, scope, exportedSymbols, topFunctions);
  const purpose = inferFilePurpose(file.path, scope);

  return {
    analyzer: analysis.analyzer,
    analysisConfidence: analysis.confidence,
    hash: contentHash(file),
    imports,
    exportedSymbols,
    symbols: analysis.symbols,
    topFunctions,
    lines: file.lines,
    ...(purpose ? { purpose } : {}),
    scope,
    searchTerms,
    importance
  };
}

function classifyFileScope(
  file: ScannedFile,
  exportedSymbols: string[],
  imports: string[]
): FileScope {
  const path = file.path.toLowerCase();
  const name = path.split("/").at(-1) ?? path;
  const text = `${path} ${name} ${exportedSymbols.join(" ")} ${imports.join(" ")}`.toLowerCase();

  if (isTestFile(path)) return "test";
  if (path.endsWith(".md") || path.endsWith(".mdx") || path.startsWith("docs/")) return "docs";
  // Single-file components and SvelteKit page/layout files are UI even when they
  // live under a routes/ folder; +server files stay API (matched below).
  if (/\.(svelte|vue|astro)$/.test(path) || /(^|\/)\+(page|layout|error)(\.server)?\.[cm]?[jt]s$/.test(path)) return "ui";
  if (/(^|\/)(api|apis|routes?|controllers?|actions?)\//.test(path)) return "api";
  if (/(^|\/)(server|app|main|index)\.[cm]?[jt]sx?$/.test(path) && imports.some((specifier) => /routes?|controllers?|api/.test(specifier))) return "api";
  if (/(^|\/)(views?|pages?|components?|screens?|templates?|layouts?)\//.test(path)) return "ui";
  if (/(^|\/)(models?|entities|repositories|schemas?|migrations?|database|db|prisma)\//.test(path)) return "database";
  if (/(^|\/)(commands?|cli|bin|scripts?|console)\//.test(path)) return "cli";
  if (/(^|\/)(config|configs|settings|env)\//.test(path) || /(^|[.-])(config|settings|env)\./.test(name)) return "config";
  if (/(^|\/)(lib|libs|shared|utils?|helpers?|services?)\//.test(path)) return "service";
  if (/\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/.test(exportedSymbols.join(" "))) return "api";
  if (/\b(Component|View|Page|Layout|Screen)\b/i.test(exportedSymbols.join(" "))) return "ui";
  if (/\b(model|entity|repository|schema|migration|database|db)\b/.test(text)) return "database";
  if (/\b(command|cli|program|argv)\b/.test(text)) return "cli";
  if (/\b(service|client|provider|adapter|manager|utility|utils|helper)\b/.test(text)) return "service";

  return "unknown";
}

function calculateImportance(
  path: string,
  referencedBy: number,
  isEntryPoint: boolean,
  criticalScore: number,
  scope: FileScope,
  exportedSymbols: string[],
  topFunctions: FileIndexEntry["topFunctions"]
): number {
  let importance = referencedBy * 10 + criticalScore * 5;

  if (isEntryPoint) importance += 20;
  if (/(^|\/)(index|main|app|server|layout|page|route)\./.test(path)) importance += 5;
  return Math.min(100, importance);
}

function buildFileSearchTerms(
  path: string,
  scope: FileScope,
  exportedSymbols: string[],
  topFunctions: FileIndexEntry["topFunctions"]
): string[] {
  const terms = new Set<string>();

  for (const part of splitSearchTerms(path)) {
    terms.add(part);
  }

  if (scope !== "unknown") {
    terms.add(scope);
  }

  for (const symbol of exportedSymbols) {
    for (const part of splitSearchTerms(symbol)) {
      terms.add(part);
    }
  }

  for (const item of topFunctions) {
    for (const part of splitSearchTerms(item.name)) {
      terms.add(part);
    }
  }

  return [...terms]
    .filter((term) => term.length > 1 && !isVagueSearchTerm(term))
    .slice(0, 12);
}

function inferFilePurpose(
  path: string,
  scope: FileScope
): string | undefined {
  if (scope === "docs" || scope === "test") {
    return undefined;
  }

  const normalized = path.toLowerCase();
  const knownPurpose = inferKnownFilePurpose(normalized);
  if (knownPurpose) {
    return `${path} ${knownPurpose}`;
  }

  if (scope === "unknown") {
    return undefined;
  }

  const fileName = path.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? "file";
  const responsibility = splitSearchTerms(fileName).join(" ") || fileName.toLowerCase();
  return `${path} implements ${responsibility} ${scope} responsibilities.`;
}

function inferKnownFilePurpose(path: string): string | undefined {
  if (/\/ai\/provider\.[cm]?[jt]s$/.test(path)) {
    return "selects the configured AI provider and resolves model routing for AI-powered commands.";
  }
  if (/\/ai\/groq\.[cm]?[jt]s$/.test(path)) {
    return "implements Groq requests, retries, streaming, and provider-specific errors.";
  }
  if (/\/ai\/openrouter\.[cm]?[jt]s$/.test(path)) {
    return "implements OpenRouter requests, model selection, streaming, and provider-specific errors.";
  }
  if (/\/ai\/prompts\.[cm]?[jt]s$/.test(path)) {
    return "constructs grounded prompts from snapshot data.";
  }
  if (/\/ai\/completion\.[cm]?[jt]s$/.test(path)) {
    return "coordinates streaming and non-streaming AI completion output.";
  }
  if (/(^|\/)types?\.[cm]?[jt]s$/.test(path)) {
    return "defines shared type contracts used by neighboring modules.";
  }
  return undefined;
}

function buildOnboardingPath(
  files: ScannedFile[],
  entryPoints: string[],
  criticalFiles: ProjectMap["criticalFiles"],
  fileIndex: Record<string, FileIndexEntry>
): string[] {
  const availableFiles = new Set(files.map((file) => file.path));
  const path = new Set<string>();

  for (const candidate of ["README.md", "readme.md", "AGENTS.md", "DEVMAP.md", "package.json"]) {
    if (availableFiles.has(candidate)) {
      path.add(candidate);
    }
  }

  for (const entryPoint of entryPoints) {
    path.add(entryPoint);
  }

  for (const file of criticalFiles.map((item) => item.path)) {
    path.add(file);
  }

  for (const [file, metadata] of Object.entries(fileIndex)
    .sort(([, left], [, right]) => right.importance - left.importance)) {
    if (metadata.scope !== "test" && metadata.scope !== "docs") {
      path.add(file);
    }
  }

  return [...path].slice(0, 12);
}

function buildChangeImpact(
  fileIndex: Record<string, FileIndexEntry>,
  operations: OperationMap | undefined,
  graph: Record<string, string[]>
): ProjectMap["changeImpact"] {
  const reverseDependencies = buildReverseDependencies(graph);
  const handlers = new Map<string, string[]>();
  for (const operation of operations?.operations ?? []) {
    const ids = handlers.get(operation.file) ?? [];
    ids.push(operation.id);
    handlers.set(operation.file, ids);
  }
  const impacts: ProjectMap["changeImpact"] = {};

  for (const file of Object.keys(fileIndex)) {
    const impactNames = (handlers.get(file) ?? []).sort(compareText);
    const dependents = reverseDependencies[file] ?? [];

    if (impactNames.length > 0 || dependents.length > 0) {
      impacts[file] = { impacts: impactNames, dependents };
    }
  }

  return impacts;
}

function buildReverseDependencies(graph: Record<string, string[]>): Record<string, string[]> {
  const reverse: Record<string, string[]> = {};

  for (const [file, dependencies] of Object.entries(graph)) {
    for (const dependency of dependencies) {
      reverse[dependency] ??= [];
      reverse[dependency].push(file);
    }
  }

  for (const dependents of Object.values(reverse)) {
    dependents.sort();
  }

  return reverse;
}

/** Migrations, generated code and lock/log files are never architecture. */
function isExcludedFromRanking(path: string): boolean {
  const lower = path.toLowerCase();
  return /\/(prisma\/)?migrations?\//.test(lower)
    || /\.sql$/.test(lower)
    || /\/generated\//.test(lower)
    || /\.generated\./.test(lower)
    || /\.(lock|log|map)$/.test(lower);
}

function isTestFile(path: string): boolean {
  return isTestPath(path);
}

function isVagueSearchTerm(term: string): boolean {
  return new Set([
    "app",
    "data",
    "feature",
    "file",
    "handler",
    "logic",
    "page",
    "service",
    "system"
  ]).has(term);
}

function detectAnalysisWarnings(
  files: ScannedFile[],
  entryPoints: string[],
  criticalFiles: ProjectMap["criticalFiles"]
): string[] {
  const warnings: string[] = [];

  if (entryPoints.length === 0) {
    warnings.push("No entry points detected. The project structure may not be fully recognized.");
  }

  if (criticalFiles.length === 0) {
    warnings.push("No critical files detected. Dependency analysis may be incomplete.");
  }

  const unread = files.filter((file) => file.oversize);
  if (unread.length > 0) {
    const names = unread.slice(0, 5).map((file) => file.path).join(", ");
    warnings.push(
      `${unread.length} file(s) over ${MAX_READ_BYTES / (1024 * 1024)} MB were listed but not read: ${names}${unread.length > 5 ? ", ..." : ""}.`
    );
  }

  const packageJson = files.find((file) => file.path === "package.json");
  if (!packageJson) {
    return warnings;
  }

  try {
    parseJsonText(packageJson.content);
  } catch {
    warnings.push("package.json could not be parsed. Dependency-based detection may be incomplete.");
  }

  return warnings;
}

// Lookarounds, not `([A-Z]+)([A-Z][a-z])`: that pattern is quadratic on a long run
// of capitals, and a 100,000-letter class name made the index step take 7 seconds.
function splitSearchTerms(value: string): string[] {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, " ");

  return spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
