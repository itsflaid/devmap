import type { ScannedFile } from "../analysis/fileScanner.js";
import type { DetectedFramework } from "../detectors/frameworkDetector.js";
import type { RouteInfo } from "../detectors/routeDetector.js";
import { isArchitectureSource } from "../graph/index.js";
import { languageLabel, OTHER_LANGUAGE_EXTENSIONS } from "./projectMetadata.js";

const JS_TS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;

/** Share of source files in other languages from which the gap is worth reporting. */
const OTHER_LANGUAGE_SHARE = 0.25;

const PAGE_FRAMEWORKS = new Set<DetectedFramework>([
  "nuxt", "sveltekit", "astro", "remix", "react-router", "tanstack-start", "tanstack-router",
  "expo", "solid-start", "qwik", "angular"
]);
const API_FRAMEWORKS = new Set<DetectedFramework>([
  "nestjs", "adonisjs", "fastify", "express", "hono", "elysia", "koa"
]);

/**
 * Says where the map is knowingly incomplete, so an empty or short route list is
 * not read as "this project has none".
 */
export function detectCoverageWarnings(
  files: ScannedFile[],
  frameworks: DetectedFramework[],
  routes: RouteInfo[]
): string[] {
  const warnings: string[] = [];
  const source = files.filter((file) => isArchitectureSource(file.path));

  const jsFiles = source.filter((file) => JS_TS.test(file.path)).length;
  const others = OTHER_LANGUAGE_EXTENSIONS
    .map(([language, extensions]) => ({
      language,
      count: source.filter((file) => extensions.includes(file.extension)).length
    }))
    .filter((entry) => entry.count > 0)
    .sort((left, right) => right.count - left.count);
  const otherFiles = others.reduce((sum, entry) => sum + entry.count, 0);

  if (otherFiles > 0 && otherFiles >= (otherFiles + jsFiles) * OTHER_LANGUAGE_SHARE) {
    const names = others.map((entry) => languageLabel(entry.language)).join(", ");
    warnings.push(
      `${otherFiles} of ${otherFiles + jsFiles} source files are ${names}. DevMap reads routes and operations only from JavaScript and TypeScript, so both lists leave that code out.`
    );
  }

  const pages = routes.filter((route) => route.kind === "page").length;
  const apis = routes.length - pages;
  for (const framework of frameworks) {
    const missing = PAGE_FRAMEWORKS.has(framework) && pages === 0 ? "page routes"
      : API_FRAMEWORKS.has(framework) && apis === 0 ? "API routes"
      : framework === "nextjs" && routes.length === 0 ? "routes"
      : undefined;
    if (missing) {
      warnings.push(
        `Detected ${framework} but found no ${missing}. They may be declared in a form DevMap does not read, so check the source before relying on the route list.`
      );
    }
  }

  return warnings;
}
