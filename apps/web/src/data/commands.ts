/**
 * The eleven commands shown in the command explorer.
 *
 * `out` lines use a one-character prefix for styling:
 *   "§ " section heading   "· " dim / secondary   "+ " highlighted
 *   anything else is plain text; "" is a blank line.
 *
 * Source of the output (`source`):
 *   "real"         captured by running the built CLI with no API key, then
 *                  trimmed. It ran on a copy of this repository (shown as
 *                  ~/devmap), or on github.com/itsflaid/devnote where `project`
 *                  says so, because that app has a database and API routes.
 *   "illustrative" the command needs an interactive prompt or an AI provider, so the
 *                  lines are written from the messages in packages/cli/src/commands.
 *
 * To refresh the real ones: build packages/cli, copy the project somewhere outside git,
 * run `node packages/cli/dist/index.js <command>` there, and trim the output. Do not
 * edit lines by hand.
 */
export type CommandGroup = "Set up" | "Map" | "Ask" | "Read" | "Serve";

export interface CommandEntry {
  id: string;
  /** What the user types, without the leading "$ ". */
  cmd: string;
  /** Name shown in the list. */
  name: string;
  group: CommandGroup;
  summary: string;
  needsAi?: boolean;
  source: "real" | "illustrative";
  /** Project the real output comes from, when it is not this repository. */
  project?: "devnote";
  out: string[];
}

export const COMMANDS: CommandEntry[] = [
  {
    id: "init",
    cmd: "devmap init",
    name: "devmap init",
    group: "Set up",
    summary: "Set up DevMap for this project and pick an AI provider if you want one.",
    source: "illustrative",
    out: [
      "◆ Validating Groq API key",
      "◆ Groq API key is valid",
      "◆ Config saved to ~/.devmap/config.json",
      "◆ Added .devmap/ to .gitignore",
      "◆ Created DEVMAP.md",
      "◆ Created AGENTS.md",
      "+ ◆ Next: devmap analyze"
    ]
  },
  {
    id: "config-model",
    cmd: "devmap config model llama-3.3-70b-versatile",
    name: "devmap config model",
    group: "Set up",
    summary: "Pick the model the AI-powered commands use.",
    needsAi: true,
    source: "illustrative",
    out: [
      "◆ Default model override set to llama-3.3-70b-versatile."
    ]
  },
  {
    id: "doctor",
    cmd: "devmap doctor",
    name: "devmap doctor",
    group: "Set up",
    summary: "Check your setup and print a report you can paste into a bug report.",
    source: "real",
    out: [
      "§ DevMap Doctor",
      "Node.js            v22.23.5 (supported)",
      "OS                 linux/x64",
      "Project            devmap-workspace",
      "Framework          astro",
      "Package Manager    pnpm",
      "Snapshot           valid",
      "Snapshot age       up to date",
      "MCP server         ready (9 tools)",
      "API key            not configured",
      "",
      "§ Notes",
      "· AI is optional and not configured. Add a provider key with: devmap config key",
      "+ ◆ No issues found"
    ]
  },
  {
    id: "analyze",
    cmd: "devmap analyze",
    name: "devmap analyze",
    group: "Map",
    summary: "Scan the project and write the .devmap folder. Static analysis, no AI required.",
    source: "real",
    out: [
      "§ DevMap Analyze",
      "◆ Scanning ~/devmap",
      "◆ Scanned 432 files",
      "◆ Dependencies mapped",
      "◆ Detected 6 features",
      "◆ Mapped 4 operations",
      "◆ Project index built",
      "Project            devmap-workspace",
      "Framework          astro",
      "Files              432",
      "Operations         4",
      "",
      "§ Entry Points",
      "◆ packages/cli/src/index.ts",
      "◆ apps/web/src/pages/docs.astro",
      "· … 4 more",
      "",
      "+ ◆ Snapshot saved to .devmap/snapshot.json",
      "+ ◆ Agent navigation saved to .devmap/index.json and .devmap/features/",
      "· Ask the operation map: devmap trace <route or file>, devmap data <Model>"
    ]
  },
  {
    id: "map",
    cmd: "devmap map",
    name: "devmap map",
    group: "Map",
    summary: "Show the dependency tree from the saved analysis, without scanning again.",
    source: "real",
    out: [
      "§ DevMap — map: project",
      "",
      "§ Features",
      "  - AI Integration (5 files)",
      "  - Caching (5 files)",
      "  - CLI Commands (11 files)",
      "  - Documentation (13 files)",
      "  - Home (18 files)",
      "  - Testing (1 file)",
      "",
      "§ Feature relationships",
      "  - CLI Commands → AI Integration",
      "  - CLI Commands → Caching",
      "  - Documentation → Home",
      "",
      "· 53 of 432 files belong to a detected feature.",
      "+ ◆ Wrote .devmap/maps/project.mermaid"
    ]
  },
  {
    id: "flow",
    cmd: "devmap flow",
    name: "devmap flow",
    group: "Map",
    summary: "Walk a feature or request step by step, as a Mermaid diagram or in the terminal.",
    source: "real",
    out: [
      "· AI flow narration is not configured. Run devmap config key to enable it.",
      "",
      "§ Flows written",
      "◆ AI Integration flow",
      "◆ CLI Commands flow",
      "◆ Documentation flow",
      "◆ Request /robots.txt",
      "◆ Request /sitemap.xml",
      "",
      "+ ◆ Wrote .devmap/flows/cli-commands-flow.md",
      "+ ◆ Wrote .devmap/flows/cli-commands-flow.mermaid"
    ]
  },
  {
    id: "trace",
    cmd: 'devmap trace "GET /api/snippets/[id]"',
    name: "devmap trace",
    group: "Ask",
    summary: "What one endpoint, page or action checks, reads, writes and answers, with file and line.",
    source: "real",
    project: "devnote",
    out: [
      "§ DevMap — trace: GET /api/snippets/[id]",
      "GET /api/snippets/[id]",
      "  file     apps/web/src/app/api/snippets/[id]/route.ts:16",
      "  access   requireUserId (apps/web/src/lib/apiAuth.ts) -> 401",
      "+   reads    Snippet.findFirst [where id, userId]  :21",
      "  calls    requireUserId (apps/web/src/lib/apiAuth.ts)",
      "  errors   401, 404",
      "",
      "· note: apps/web/src/proxy.ts runs before matching requests; its checks are not in the cards."
    ]
  },
  {
    id: "data",
    cmd: "devmap data",
    name: "devmap data",
    group: "Ask",
    summary: "Which operations read and write each data model.",
    source: "real",
    project: "devnote",
    out: [
      "§ DevMap — data",
      "Collection         3 writes, 3 reads in 6 operations",
      "Like               2 writes, 5 reads in 3 operations",
      "SavedSnippet       2 writes, 14 reads in 11 operations",
      "+ Snippet            7 writes, 52 reads in 24 operations",
      "SnippetCollection  2 writes, 1 read in 3 operations",
      "SnippetTag         1 write, 0 reads in 1 operation",
      "Tag                0 writes, 6 reads in 6 operations",
      "User               1 write, 1 read in 1 operation",
      "Workspace          5 writes, 4 reads in 7 operations",
      "WorkspaceMember    6 writes, 24 reads in 19 operations",
      "WorkspaceSnippet   3 writes, 2 reads in 5 operations"
    ]
  },
  {
    id: "onboarding",
    cmd: "devmap onboarding",
    name: "devmap onboarding",
    group: "Read",
    summary: "A reading order for someone new to the codebase: where to start, what to read next.",
    source: "real",
    out: [
      "§ DevMap Onboarding",
      "devmap-workspace",
      "Typescript · Astro · Groq · OpenRouter",
      "",
      "§ What this is",
      "devmap-workspace handles ai integration, caching, cli commands. Integrates with Groq, OpenRouter.",
      "",
      "§ Start here",
      "1",
      "  File           examples/todo-app/prisma/schema.prisma",
      "  Why read this  Understand the data model and entity relationships",
      "2",
      "  File           packages/cli/src/index.ts",
      "  Why read this  Execution entry point — see available commands or routes",
      "3",
      "  File           apps/web/src/pages/docs.astro",
      "  Why read this  Execution entry point — see available commands or routes"
    ]
  },
  {
    id: "explain",
    cmd: "devmap explain packages/cli/src/index.ts",
    name: "devmap explain",
    group: "Read",
    summary: "Ask about a file or feature and get an answer grounded in the analysis.",
    needsAi: true,
    source: "illustrative",
    out: [
      "· Context files: packages/cli/src/index.ts",
      "",
      "§ Answer",
      "The CLI entry point. It builds the commander program and hands",
      "init, analyze, trace, data, onboarding, map, flow, explain, config,",
      "doctor and mcp to their command handlers."
    ]
  },
  {
    id: "mcp",
    cmd: "devmap mcp",
    name: "devmap mcp",
    group: "Serve",
    summary: "Run DevMap as an MCP server. Your agent starts it and calls tools; you rarely run it by hand.",
    source: "illustrative",
    project: "devnote",
    // The ready line is the real stderr of `devmap mcp`. The call below it is protocol
    // traffic from a client, not terminal output: the answer is what devmap_trace
    // returned over stdio on devnote, trimmed.
    out: [
      "· DevMap MCP server ready (root: ~/devnote)",
      "",
      "§ Agent calls devmap_trace",
      "→ target: GET /api/snippets/[id]",
      "",
      "§ DevMap answers",
      "GET /api/snippets/[id]",
      "  access   requireUserId (apps/web/src/lib/apiAuth.ts) -> 401",
      "  reads    Snippet.findFirst [where id, userId]  :21",
      "· …",
      "",
      "+ snapshot.stale: false"
    ]
  }
];

export const COMMAND_GROUPS: CommandGroup[] = ["Set up", "Map", "Ask", "Read", "Serve"];

/** Which command is open when the page loads. */
export const DEFAULT_COMMAND = "analyze";
