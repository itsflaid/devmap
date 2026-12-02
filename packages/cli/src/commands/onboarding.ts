import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ProjectMap } from "../analyzers/pipeline/index.js";
import { isSnapshotStale, readSnapshotOrThrow } from "../cache/snapshot.js";
import { buildOnboardingModel } from "../onboarding/modelBuilder.js";
import type {
  AreaRow, ConceptualStep, FeatureSummary, OnboardingLanguage, OnboardingModel, StartHereItem, TraceFirstItem
} from "../onboarding/model.js";
import { DevmapError } from "../utils/errors.js";
import { output, withJsonOutput } from "../utils/output.js";
import { createPrompt, type Prompt } from "../utils/prompt.js";

export type { OnboardingLanguage } from "../onboarding/model.js";

export type OnboardingOptions = {
  json?: boolean;
  language?: string;
  projectRoot?: string;
  prompt?: Prompt;
  target?: string;
  write?: boolean;
};

export type OnboardingGuide = {
  status: "ok";
  language: OnboardingLanguage;
  projectName: string;
  tagline: string;
  stackLine: string;
  whatThisIs: string;
  howItWorks: ConceptualStep[];
  features: FeatureSummary[];
  areas: AreaRow[];
  traceFirst: TraceFirstItem[];
  mapLimits: string[];
  startHere: StartHereItem[];
  snapshot: {
    generatedAt: string;
    stale: boolean;
  };
  markdown: string;
  writtenPath: string | null;
};

export async function onboardingCommand(options: OnboardingOptions = {}): Promise<void> {
  if (options.json) {
    await withJsonOutput(async () => {
      output.json(await runOnboarding(options));
    });
    return;
  }

  const guide = await runOnboarding(options);
  output.section("DevMap Onboarding");
  if (guide.snapshot.stale) {
    output.warning("Snapshot is stale: this guide may use outdated project structure.");
    output.note("Run devmap analyze --fresh, then repeat devmap onboarding.");
  }
  output.markdown(guide.markdown);

  if (guide.writtenPath) {
    output.success(`Wrote ${guide.writtenPath}`);
  } else {
    output.note("To write this guide to ONBOARDING.md, run devmap onboarding --write.");
  }
}

async function runOnboarding(options: OnboardingOptions): Promise<OnboardingGuide> {
  const projectRoot = resolve(options.projectRoot ?? options.target ?? ".");
  const snapshot = await readSnapshotOrThrow(projectRoot);
  const stale = await isSnapshotStale(projectRoot, snapshot);
  const language = await resolveOnboardingLanguage(options);
  const model = buildOnboardingModel(snapshot, language);
  model.isStale = stale;

  const markdown = buildOnboardingMarkdown(model, { stale, language, flows: snapshot.flows });
  const writtenPath = options.write ? "ONBOARDING.md" : null;

  if (writtenPath) {
    await writeFile(join(projectRoot, writtenPath), `${markdown}\n`, "utf8");
  }

  return {
    status: "ok",
    language,
    projectName: model.projectName,
    tagline: model.tagline,
    stackLine: model.stackLine,
    whatThisIs: model.whatThisIs,
    howItWorks: model.howItWorks,
    features: model.features,
    areas: model.areas,
    traceFirst: model.traceFirst,
    mapLimits: model.mapLimits,
    startHere: model.startHere,
    snapshot: {
      generatedAt: snapshot.generatedAt,
      stale
    },
    markdown,
    writtenPath
  };
}

export function buildOnboardingMarkdown(
  model: OnboardingModel,
  options: {
    stale?: boolean;
    language?: OnboardingLanguage;
    flows?: ProjectMap["flows"];
  } = {}
): string {
  const lang = options.language ?? model.language;
  const sections: string[] = [];

  sections.push(`# ${model.projectName}`);
  sections.push("");
  sections.push(model.tagline);
  if (model.stackLine) sections.push(`\`${model.stackLine}\``);
  sections.push("");

  if (options.stale || model.isStale) {
    sections.push(lang === "id"
      ? "> ⚠ Snapshot stale — jalankan `devmap analyze --fresh` sebelum mengandalkan guide ini."
      : "> ⚠ Snapshot is stale — run `devmap analyze --fresh` before relying on this guide."
    );
    sections.push("");
  }

  sections.push("---");
  sections.push("");

  sections.push(lang === "id" ? "## Tentang project ini" : "## What this is");
  sections.push("");
  sections.push(model.whatThisIs);
  sections.push("");

  sections.push(lang === "id" ? "## Cara kerjanya" : "## How it works");
  sections.push("");
  for (let i = 0; i < model.howItWorks.length; i++) {
    sections.push(`${i + 1}. ${model.howItWorks[i].step}`);
  }
  sections.push("");

  if (model.areas.length > 0) {
    sections.push(lang === "id" ? "## Area" : "## Areas");
    sections.push("");
    sections.push(...renderAreaTable(model.areas, lang, model.areaTotal));
    sections.push("");
  } else if (model.features.length > 0) {
    sections.push(lang === "id" ? "## Fitur yang ada" : "## What's inside");
    sections.push("");
    sections.push(...renderFeatureTable(model.features, lang));
    sections.push("");
  }

  if (model.traceFirst.length > 0) {
    sections.push(lang === "id" ? "## Trace ini dulu" : "## Trace these first");
    sections.push("");
    sections.push(...renderTraceFirst(model.traceFirst));
    sections.push("");
  }

  if (model.startHere.length > 0) {
    sections.push(lang === "id" ? "## Mulai dari sini" : "## Start here");
    sections.push("");
    sections.push(...renderStartHereTable(model.startHere, lang));
    sections.push("");
  }

  if (model.mapLimits.length > 0) {
    sections.push(lang === "id" ? "## Yang tidak terlihat oleh map" : "## What the map can't see");
    sections.push("");
    sections.push(...model.mapLimits.map((limit) => `- ${limit}`));
    sections.push("");
  }

  const flows = options.flows ?? [];
  if (flows.length > 0) {
    sections.push(lang === "id" ? "## Flow utama" : "## Key flows");
    sections.push("");
    sections.push(...renderKeyFlows(flows, lang));
    sections.push("");
  }

  sections.push(lang === "id" ? "## Lebih dalam" : "## Go deeper");
  sections.push("");
  sections.push(...renderGoDeeper(lang));
  sections.push("");

  sections.push("---");
  sections.push(lang === "id"
    ? "*Dibuat oleh DevMap · Jalankan `devmap analyze` untuk refresh*"
    : "*Generated by DevMap · Run `devmap analyze` to refresh*"
  );

  return sections.join("\n").replace(/\n{3,}/g, "\n\n");
}

function renderFeatureTable(features: FeatureSummary[], lang: OnboardingLanguage): string[] {
  const header = lang === "id"
    ? ["| Fitur | Fungsi |", "|-------|--------|"]
    : ["| Feature | What it does |", "|---------|-------------|"];

  const rows = features.map((f) => {
    const entryNote = f.entryFile ? ` Entry: \`${f.entryFile}\`` : "";
    return `| ${f.name} | ${f.what}${entryNote} |`;
  });

  return [...header, ...rows];
}

function renderAreaTable(areas: AreaRow[], lang: OnboardingLanguage, total: number): string[] {
  const header = lang === "id"
    ? ["| Area | Operation | Menulis | Tanpa check |", "|------|-----------|---------|-------------|"]
    : ["| Area | Operations | Writes | No check found |", "|------|------------|--------|----------------|"];
  const rows = areas.map((area) =>
    `| ${area.name} | ${area.operations} | ${area.writes.slice(0, 4).join(", ") || "-"} | ${area.noCheck ?? "-"} |`);
  const more = total > areas.length ? (lang === "id" ? ` ${total - areas.length} area lain: \`devmap map\`.` : ` ${total - areas.length} more areas: \`devmap map\`.`) : "";
  return [...header, ...rows, "", more.trim(), lang === "id" ? "Buka satu area dengan `devmap map <area>`." : "Open one area with `devmap map <area>`."];
}

function renderTraceFirst(items: TraceFirstItem[]): string[] {
  return items.map((item) => `- \`devmap trace "${item.operation}"\` (${item.model})`);
}

function renderStartHereTable(items: StartHereItem[], lang: OnboardingLanguage): string[] {
  const header = lang === "id"
    ? ["| # | File | Kenapa baca ini |", "|---|------|-----------------|"]
    : ["| # | File | Why read this |", "|---|------|---------------|"];

  const rows = items.map((item) =>
    `| ${item.order} | \`${item.path}\` | ${item.reason} |`
  );

  return [...header, ...rows];
}

function renderKeyFlows(flows: ProjectMap["flows"], lang: OnboardingLanguage): string[] {
  const lines: string[] = [];

  const topFlows = flows
    .filter((f) => f.steps.length > 1)
    .slice(0, 3);

  for (const flow of topFlows) {
    lines.push(`### ${flow.name}`);
    lines.push("");

    if (flow.entryPoint) {
      lines.push(`\`${flow.entryPoint}\``);
    }

    for (let i = 0; i < flow.steps.length; i++) {
      const step = flow.steps[i];
      const isLast = i === flow.steps.length - 1;
      const fileLabel = step.file ? `\`${step.file}\`` : step.label;
      const purposeNote = step.purpose ? `  — ${step.purpose}` : "";
      const prefix = isLast ? "  └─" : "  ├─";
      lines.push(`${prefix} ${fileLabel}${purposeNote}`);
    }

    lines.push("");
  }

  return lines;
}

// Only commands registered in index.ts; a new command must be added here to appear in the guide.
const AVAILABLE_COMMANDS = new Set([
  "init",
  "analyze",
  "onboarding",
  "config",
  "doctor",
  "map",
  "flow",
  "explain",
  "trace",
  "data",
]);

type GoDeeperEntry = {
  command: string;
  args?: string;
  en: string;
  id: string;
};

const GO_DEEPER_ENTRIES: GoDeeperEntry[] = [
  { command: "trace", args: "<route>", en: "see what an endpoint, page or action checks, reads and writes", id: "lihat apa yang dicek, dibaca dan ditulis sebuah endpoint, halaman atau action" },
  { command: "data", args: "<Model>", en: "see which operations read and write a model", id: "lihat operasi mana yang membaca dan menulis sebuah model" },
  { command: "analyze", args: "<target>", en: "analyze project structure and generate a static map", id: "analisis struktur proyek dan hasilkan peta statis" },
  { command: "doctor", en: "diagnose DevMap setup issues", id: "diagnosis masalah pengaturan DevMap" },
  { command: "config", args: "model <model>", en: "set a model override or restore automatic routing", id: "atur override model atau routing otomatis" },
  { command: "init", en: "initialize DevMap configuration", id: "inisialisasi konfigurasi DevMap" },
  { command: "explain", args: "<file>", en: "understand what a specific file does", id: "pahami apa yang dilakukan file tertentu" },
  { command: "map", en: "see the areas of the project, or one area, file or feature", id: "lihat area proyek, atau satu area, file atau feature" },
  { command: "flow", en: "trace a request end-to-end", id: "trace request dari awal sampai akhir" },
];

function renderGoDeeper(lang: OnboardingLanguage): string[] {
  return GO_DEEPER_ENTRIES
    .filter(entry => AVAILABLE_COMMANDS.has(entry.command))
    .map(entry => {
      const cmd = entry.args
        ? `devmap ${entry.command} ${entry.args}`
        : `devmap ${entry.command}`;
      const desc = lang === "id" ? entry.id : entry.en;
      return `- \`${cmd}\` — ${desc}`;
    });
}

async function resolveOnboardingLanguage(options: OnboardingOptions): Promise<OnboardingLanguage> {
  const explicitLanguage = normalizeOnboardingLanguage(options.language);
  if (explicitLanguage) {
    return explicitLanguage;
  }
  if (options.language?.trim()) {
    throw new DevmapError(
      `Unsupported onboarding language "${options.language.trim()}".`,
      "Use --language en or --language id."
    );
  }

  if (options.json || (!options.prompt && !process.stdin.isTTY)) {
    return "en";
  }

  const prompt = options.prompt ?? createPrompt();

  try {
    const answer = await prompt.ask(
      "Onboarding language? [en/id] (default: en): "
    );
    return normalizeOnboardingLanguage(answer) ?? "en";
  } finally {
    prompt.close();
  }
}

function normalizeOnboardingLanguage(value: string | undefined): OnboardingLanguage | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  if (["id", "ind", "indo", "indonesia", "indonesian", "bahasa indonesia"].includes(normalized)) {
    return "id";
  }
  if (["en", "eng", "english", "inggris"].includes(normalized)) {
    return "en";
  }

  return null;
}
