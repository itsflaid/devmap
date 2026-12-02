#!/usr/bin/env node
import { Command } from "commander";
import { analyzeCommand } from "./commands/analyze.js";
import { configKeyCommand, configModelCommand } from "./commands/config.js";
import { doctorCommand } from "./commands/doctor.js";
import { explainCommand } from "./commands/explain.js";
import { flowCommand } from "./commands/flow.js";
import { initCommand } from "./commands/init.js";
import { mapCommand } from "./commands/map.js";
import { mcpCommand } from "./commands/mcp.js";
import { onboardingCommand } from "./commands/onboarding.js";
import { dataCommand, traceCommand } from "./commands/trace.js";
import { printHelp } from "./utils/help.js";
import { parseMcpClients } from "./utils/mcpConfig.js";
import { printWelcome } from "./utils/welcome.js";
import { DevmapError, runSafely } from "./utils/errors.js";
import { DEVMAP_VERSION } from "./utils/packageMetadata.js";

const program = new Command();

program
  .name("devmap")
  .description("Understand any codebase in minutes, not days.")
  .version(DEVMAP_VERSION);

program
  .command("init")
  .description("Initialize DevMap configuration")
  .option("--mcp <clients>", "also register the MCP server (comma-separated: opencode, claude, cursor)")
  .option("--json", "output machine-readable JSON")
  .action(async (options) => initCommand({
    json: options.json,
    ...(options.mcp ? { mcpClients: parseMcpClients(options.mcp) } : {})
  }));

program
  .command("analyze")
  .description("Analyze project structure and generate a static project map")
  .argument("[target]", "folder to analyze", ".")
  .option("--fresh", "ignore cache and run a fresh analysis")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => analyzeCommand(target, options));

program
  .command("onboarding")
  .alias("onboard")
  .description("Generate a project onboarding guide from the DevMap snapshot")
  .argument("[target]", "folder with a DevMap snapshot", ".")
  .option("--write", "write ONBOARDING.md")
  .option("--language <language>", "language for generated onboarding markdown (en or id)")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => onboardingCommand({
    target,
    language: options.language,
    write: options.write,
    json: options.json
  }));

program
  .command("map")
  .description("Map the project: its areas, one area, one file or one feature")
  .argument("[target]", "area name, file path or feature name — omit for the areas of the whole project")
  .option("--depth <n>", "override traversal depth for file/feature mode", (value) => Number.parseInt(value, 10))
  .option("--all", "show everything, untruncated — full file-level dump in project mode; uncapped fan-in/fan-out lists in file/feature mode")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => mapCommand(target, {
    json: options.json,
    depth: options.depth,
    all: options.all
  }));

program
  .command("flow")
  .description("Trace how a feature or API route works end to end")
  .argument("[target]", "feature or flow name — omit for curated top flows")
  .option("--all", "include lower-confidence features and non-API routes, uncapped")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => flowCommand(target, { json: options.json, all: options.all }));

program
  .command("trace")
  .description("Show what a route, page or action does: access, data, errors and callers")
  .argument("[target]", "route, procedure, action or file — omit to list operations")
  .option("--limit <n>", "how many cards (or ids) to show", (value) => Number.parseInt(value, 10))
  .option("--diagram", "also draw each card as a Mermaid sequence diagram")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => traceCommand(target, {
    json: options.json,
    limit: options.limit,
    diagram: options.diagram
  }));

program
  .command("data")
  .description("Show which operations read and write each data model")
  .argument("[model]", "model or table name — omit to list models")
  .option("--reads", "only reads")
  .option("--writes", "only writes")
  .option("--limit <n>", "how many uses to show per list", (value) => Number.parseInt(value, 10))
  .option("--json", "output machine-readable JSON")
  .action((model, options) => dataCommand(model, {
    json: options.json,
    limit: options.limit,
    ...(options.reads !== options.writes ? { access: options.reads ? "read" : "write" } : {})
  }));

program
  .command("explain")
  .description("Ask what a specific file, feature, or function does")
  .argument("<target>", "file path, feature name, or function name")
  .option("--write", "also write .devmap/explain/<name>.md")
  .option("--json", "output machine-readable JSON")
  .action((target, options) => explainCommand(target, {
    json: options.json,
    write: options.write
  }));

const configCommand = program
  .command("config")
  .description("Update DevMap configuration");

configCommand
  .command("model")
  .description("Set a model override or restore automatic routing")
  .argument("<model>", "Groq model ID or auto")
  .option("--local", "write a project-local override to .devmap/config.local.json")
  .option("--json", "output machine-readable JSON")
  .action((model, options) => configModelCommand(model, {
    json: options.json,
    local: options.local
  }));

configCommand
  .command("key")
  .description("Set or replace the AI provider API key (AI is optional)")
  .argument("[apiKey]", "API key; omit to read it from the provider env var or be prompted")
  .option("--provider <provider>", "groq, openrouter or custom (defaults to the configured provider)")
  .option("--json", "output machine-readable JSON")
  .action(async (apiKey, options) => {
    if (options.provider && !["groq", "openrouter", "custom"].includes(options.provider)) {
      throw new DevmapError(
        `Unknown provider: ${options.provider}.`,
        "Use groq, openrouter or custom."
      );
    }
    await configKeyCommand(apiKey, {
      json: options.json,
      ...(options.provider ? { provider: options.provider } : {})
    });
  });

program
  .command("mcp")
  .description("Run DevMap as an MCP server (stdio) so AI agents can query the project map")
  .option("--root <path>", "project root containing .devmap/snapshot.json", ".")
  .option("--auto-refresh", "re-analyze automatically when the snapshot is stale or missing (default: off)")
  .option("--allow-ai", "let analysis use the configured AI provider (default: off, static analysis only)")
  .action((options) => mcpCommand({
    root: options.root,
    autoRefresh: options.autoRefresh,
    allowAi: options.allowAi
  }));

program
  .command("doctor")
  .description("Diagnose DevMap setup")
  .option("--json", "output machine-readable JSON")
  .action((options) => doctorCommand({ json: options.json }));

await runSafely(async () => {
  if (process.argv.length === 2) {
    printWelcome(process.cwd());
    return;
  }

  if (process.argv.length === 3 && ["--help", "-h", "help"].includes(process.argv[2])) {
    printHelp(program);
    return;
  }

  await program.parseAsync(process.argv);
});
