# DevMap — Commands Reference

---

## Overview

DevMap ships the following core project commands, a server command, and one
configuration command:

* `devmap init`
* `devmap analyze`
* `devmap trace`
* `devmap data`
* `devmap onboarding`
* `devmap map`
* `devmap flow`
* `devmap explain`
* `devmap mcp`
* `devmap doctor`
* `devmap config key`
* `devmap config model`

---

## `devmap init`

Initialize DevMap configuration and prepare the current project.

### Purpose

`devmap init` sets up DevMap for local usage.

It should be run once per machine/project, or again when changing provider credentials.

### Usage

```bash
devmap init
devmap init --mcp opencode,claude,cursor   # also register the MCP server
```

The API key is optional. Press Enter at the key prompt (or run without
`GROQ_API_KEY` / `OPENROUTER_API_KEY` in a non-interactive shell) to skip AI
setup: the project files are still created and nothing is written to
`~/.devmap/config.json`. Add a key later with `devmap config key`.

### Responsibilities

* Confirm AI provider
* Input API key or read environment variable (optional, Enter skips)
* Validate API key when one is given
* Ask for a Groq model from the provider model list
* Ask for an OpenRouter model; Enter defaults to `openrouter/free`
* Save global configuration to `~/.devmap/config.json`
* Detect current project framework
* Create `.devmap/`
* Add `.devmap/` to `.gitignore`
* Generate `DEVMAP.md`
* Handle `AGENTS.md` safely: create it, append the DevMap block after a
  confirmation, or replace only an older DevMap block (between its two
  markers) after a confirmation. Nothing is changed without a yes
* Optionally register the MCP server (`--mcp`, or the interactive prompt):
  `opencode.json`, `.mcp.json` or `.cursor/mcp.json`. An existing file is merged,
  never overwritten, and a file that is not plain JSON is left alone

### Flow

```txt
Start
  ↓
Select Provider
  ↓
Input API Key
  ↓
Validate API Key
  ↓
Save Global Config
  ↓
Detect Project
  ↓
Create .devmap/
  ↓
Update .gitignore
  ↓
Generate DEVMAP.md
  ↓
Handle AGENTS.md
  ↓
Done
```

### Output Example

```txt
DevMap Setup

Provider:   ✓ Groq
API Key:    ✓ Valid
Project:    ✓ Next.js detected

Config saved: ~/.devmap/config.json
Generated: DEVMAP.md
Updated: .gitignore

Run: devmap analyze
```

### Error Cases

```txt
✗ Invalid API key

✗ Network connection failed

✗ API key missing

✗ Unable to write configuration file

✗ Unable to update .gitignore
```

---

## `devmap analyze`

Analyze the current project and generate a reusable project snapshot.

### Purpose

`devmap analyze` scans the project, detects its structure, identifies important files, and generates `.devmap/snapshot.json`.

### Usage

```bash
devmap analyze
```

`devmap analyze` uses the model stored in `~/.devmap/config.json`. Change the
stored model with `devmap config model <model-id>`.

### Responsibilities

* Scan project files
* Apply ignore rules
* Detect framework
* Detect package manager
* Detect language
* Classify project type and workspace shape separately from framework
* Detect routes
* Detect API routes
* Detect dependencies
* Detect external services
* Detect database usage
* Detect entry points
* Detect critical files
* Analyze JS/TS imports, exports, symbols, and functions with `ts-morph`
* Keep heuristic and fallback analysis for other file types
* Build a compact file index with purpose, scope, top functions/code symbols,
  search terms, feature references, and importance
* Generate minimal high-confidence feature and request/API flows
* Infer feature entry points and short business flows where possible
* Build a lightweight onboarding path and file-level change impact map
* Build the operation map: one card per endpoint, tRPC procedure, page and
  server action, read by [`devmap trace`](#devmap-trace) and
  [`devmap data`](#devmap-data)
* Generate architecture overview
* Generate `.devmap/index.json`, `.devmap/areas/*.md` and
  `.devmap/features/*.json` for agents
* Save snapshot to `.devmap/snapshot.json`

The lightweight index gives agents a concise project summary, an `operations`
section that says how to query the operation map, and a start-here-oriented
`criticalFiles` list. Each feature map provides `sourcePriority` for reading
order and behavioral `flow` steps when enough static evidence exists.

The operation map is stored in the snapshot under `operations`. If building it
fails, analyze still succeeds and the snapshot carries a warning. A warning also
appears when much of the source is in a language DevMap does not map.

### Internal Flow

```txt
Project Files
  ↓
Scanner
  ↓
Static Analyzer
  ↓
Project Map
  ↓
AI Interpretation
  ↓
Snapshot
  ↓
Terminal Output
```

### Generated Files

```txt
.devmap/index.json
.devmap/areas/*.md
.devmap/features/*.json
.devmap/snapshot.json
```

### Output Example

```txt
PROJECT      devnote
FRAMEWORK    Next.js
LANGUAGE     TypeScript

Entry Points
→ app/layout.tsx
→ app/page.tsx
→ middleware.ts

Critical Files
→ lib/db.ts
→ lib/auth.ts
→ types/index.ts

External Services
→ Neon
→ Google OAuth

Architecture
This is a full-stack Next.js application. Authentication is handled
server-side. Database access is centralized through the data layer.

Snapshot saved:
.devmap/snapshot.json

```

### Rules

* Static analysis must run before AI interpretation
* Do not send the entire project source to AI
* Snapshot must be regenerated after analyze
* Snapshot must remain compact and deterministic
* Agent index must remain small and must not duplicate full change-impact or
  dependency data
* AI metadata enrichment must be batched and optional
* Analyze must continue if purpose or search-term enrichment fails
* Raw provider errors must not be shown directly to users
* New AI interpretation streams progressively in human-readable mode
* Cached interpretation is rendered immediately without a provider request

---

## `devmap trace`

Show what one route, page, tRPC procedure or server action does.

### Purpose

> I am about to change `POST /api/snippets/[id]/copy`. What checks access, which
> rows does it touch, what can it answer, and who calls it?

`trace` reads the operation map stored in the snapshot. It never calls AI and
never writes files.

### Usage

```bash
devmap trace                                  # list the operations
devmap trace "POST /api/snippets/[id]/copy"   # one operation by id
devmap trace /api/snippets                    # every method of a path
devmap trace post.create                      # a tRPC procedure
devmap trace src/app/api/users/route.ts       # operations declared in a file
devmap trace /api/snippets --limit 10 --json
devmap trace "POST /api/snippets" --diagram   # also a Mermaid sequence diagram
```

A target is matched, in this order, as an id, a path, the file that declares an
operation, text inside an id or path, and a file that calls one. The first kind of
match that finds anything wins. `/users/:id`, `/users/[id]` and `/users/{id}` are
the same path.

### Output Example

From a real Next.js project:

```txt
POST /api/snippets/[id]/copy
  file     apps/web/src/app/api/snippets/[id]/copy/route.ts:5
  access   requireUserId (apps/web/src/lib/apiAuth.ts) -> 401
  reads    Snippet.findFirst [where id, userId]  :10
  writes   Snippet.update [where id]  :16
  calls    requireUserId (apps/web/src/lib/apiAuth.ts)
  errors   401, 404
  used by  apps/web/src/app/share/[shareId]/SharePageClient.tsx, apps/web/src/components/explore/ExploreSnippetCard.tsx, apps/web/src/components/snippet/shared/CopyButton.tsx
  screens  /dashboard, /explore, /share/[shareId], /workspaces/[id]

note: apps/web/src/proxy.ts runs before matching requests; its checks are not in the cards.
```

### Reading a Card

A line is left out when there is nothing to put in it, except `access`.

| Line | Meaning |
| --- | --- |
| `file` | Where the handler is declared |
| `wrapped` | Higher-order functions, procedure bases and middleware around the handler |
| `access` | Calls that can turn the request away or that read the session, with the statuses or codes they answer. `check in handler` means the handler refuses requests itself. `no check found` means none was seen |
| `reads`, `writes` | Data access: model and client method, the keys of the filter, and the line. `[no where]` is a Prisma query without `where`; `dynamic` means part of the filter is built at runtime; `via` names the callee that leads there |
| `calls` | Project functions the handler calls itself |
| `errors` | Status or error codes raised along the way |
| `used by` | Files that call the operation |

### CLIs and libraries

A project with no endpoint still gets cards:

* `command <name>`: a CLI command written as `x.command("name").action(...)` or `new Command("name").action(...)`; a subcommand is named after its parent (`command config key`). A command whose name or parent cannot be told (a reused variable, a name built at runtime) is left out, and commands added with `addCommand` are listed without the command they were added to
* `export <name>`: a function exported from the files `package.json` publishes as the package root, followed through re-exports, up to 200. Classes, default exports and subpath exports are not listed. Exports are read only when no other operation was found, since any module exports something

Commands and exports are not called by a client, so their cards have no `access` line, they are not counted under "no check found", and `operations.limits` in the snapshot lists what was left out.
| `screens` | Pages whose imports reach one of those calls |
| `uses api` | For a page, the operations its code calls |
| `partial` | Where reading stopped |

`note:` lines are project-wide checks that no card includes, such as Next.js
middleware, `hooks.server.ts` or a NestJS module that applies middleware. A helper
that most operations go through is listed once, under `shared helpers`.

### What It Covers

| Kind | Read from |
| --- | --- |
| Endpoints | The API routes DevMap detects: Next.js, Express, Fastify, Hono, Elysia, Koa, AdonisJS, NestJS, SvelteKit, Nuxt server routes, Remix and React Router, Astro and the other route detectors |
| tRPC procedures | Routers and their procedure bases |
| Pages | Detected page routes, with their loaders and the code they render |
| Server actions | Exports of `"use server"` modules, and framework route actions |
| Data access | Prisma (model names come from `schema.prisma`), Drizzle tables, TypeORM repositories, Supabase `.from()`; raw SQL is listed without table names |

### Limits

The cards come from static reading. Treat them as a list of places to check, not
as proof.

* `no check found` does not mean the route is public. Global middleware, proxy
  files, hooks and NestJS `MiddlewareConsumer` are only noted
* Only literal filter keys are read
* Calls are followed 6 deep. Code behind an interface is not followed
* Client URLs assembled at runtime are not matched to their endpoint
* Nuxt auto-imported server utilities are not followed
* `used by` links calls to routes by their path, and `screens` and `uses api` are
  based on imports, not on clicks, so a shared provider can widen them and a
  generated API client can leave them empty
* Languages other than JavaScript and TypeScript are not covered

### Error Cases

* No snapshot: run `devmap analyze`
* A snapshot from an older version has no operation map: run `devmap analyze --fresh`
* Nothing matches: the error lists the closest operations
* A stale snapshot prints a warning above the result

---

## `devmap data`

Show which operations read and write each data model.

### Purpose

> I am about to change the `Snippet` model. Which requests write it, and is every
> query scoped to its owner?

### Usage

```bash
devmap data                    # every model with its read and write counts
devmap data Snippet            # uses of one model
devmap data Snippet --writes   # only writes (or --reads)
devmap data Snippet --limit 100 --json
```

Model names are matched without regard to case, singular or plural.

### Output Example

```txt
Collection         3 writes, 3 reads in 6 operations
Like               2 writes, 5 reads in 3 operations
SavedSnippet       2 writes, 14 reads in 11 operations
Snippet            7 writes, 52 reads in 24 operations
...
```

```txt
Snippet
  fields   id:Int, title:String, description:String, code:String, language:String, isPublic:Boolean, shareId:String, copyCount:Int, isFavorite:Boolean, userId:Int, createdAt:DateTime, updatedAt:DateTime
  writes (7)
    POST /api/snippets  create  apps/web/src/app/api/snippets/route.ts:74
    DELETE /api/snippets/[id]  delete [where id]  apps/web/src/app/api/snippets/[id]/route.ts:90
    PUT /api/snippets/[id]  update [where id]  apps/web/src/app/api/snippets/[id]/route.ts:58
    POST /api/snippets/[id]/copy  update [where id]  apps/web/src/app/api/snippets/[id]/copy/route.ts:16
    ...
```

A model declared in the schema that no operation touches shows
`no access found`. Code outside operations (scripts, seeds, jobs that no route
starts) is not counted.

---

## `devmap onboarding`

Generate a project onboarding guide from the current snapshot.

Alias: `devmap onboard`

### Purpose

`devmap onboarding` turns `.devmap/snapshot.json` into a practical reading
guide for humans and AI agents. It should help answer:

> Where should I start reading this project?

### Usage

```bash
devmap onboarding
devmap onboarding --write
devmap onboarding --write --language id
devmap onboarding --json
```

### Responsibilities

* Read `.devmap/snapshot.json`
* Use `project`, `onboarding.recommendedPath`, `features`, `flows`,
  `criticalFiles`, and `changeImpact`
* Include a concise project narrative from snapshot facts, with a trimmed
  architecture note when useful
* Surface entry points, external services, and critical files before the
  reading path
* Print a readable terminal guide by default
* Show a follow-up hint explaining that `--write` creates `ONBOARDING.md`
* Write `ONBOARDING.md` when `--write` is passed
* Ask for Indonesian or English when writing from an interactive terminal and
  no language is provided
* Use `--language en` or `--language id` to skip the prompt
* Emit one structured JSON document when `--json` is passed
* Warn when the snapshot is stale

### Output Sections

1. What this is (tagline + prose)
2. How it works
3. What's inside (features)
4. Start here (ordered reading path)
5. Key flows
6. Go deeper (available commands)

### Rules

* Do not invent files that are not present in the snapshot
* Prefer snapshot-derived paths over generic advice
* Avoid placeholder wording such as `not inferred yet`; omit unavailable fields
* Explain what each important file is responsible for and why it should be read
* Avoid raw metadata dumps such as scores, import counts, and exported symbol
  lists in human onboarding output
* Keep the guide useful without requiring an AI call
* Treat full docs generation as a future command
* Include snapshot freshness and agent navigation policy in JSON output
* Keep `--json` non-interactive; never prompt in machine-readable mode
* Default generated onboarding language is English; use `--language id` for
  Bahasa Indonesia

---

## `devmap map`

Map the project: its areas, one area, one file, or one feature.

### Purpose

`devmap map` turns `.devmap/snapshot.json`'s operation map and dependency
graph into a navigable map. It should help answer:

> What is in this project, and where does this area or file fit?

Unlike `devmap onboarding`, this never calls AI — it's a pure traversal of
data `devmap analyze` already produced.

### Usage

```bash
devmap map                    # the areas: operations, what they write, how many have no check found
devmap map snippets           # one area: its operations, one line each (singular spelling matches too)
devmap map authentication     # a feature (an exact feature name wins over a looser area spelling)
devmap map src/lib/auth.ts    # one file (exact path or unambiguous suffix)
devmap map auth.ts            # suffix match — resolves if only one file matches
devmap map --json
```

### Responsibilities

* Read `.devmap/snapshot.json`
* Resolve the target as an area name, then a feature name, then an exact
  file path, then an unambiguous filename suffix, in that order
* File mode: show what the file uses (2 hops) and what uses it (1 hop),
  both directions, cycle-safe
* Feature mode: show internal structure rooted at the feature's entry
  point (restricted to the feature's own files), plus what it depends on
  and is depended on by outside itself
* Project mode (no target): a table of areas with their operation counts, the
  models they write and how many operations have no check found; the most
  written models; entry points; the project-wide checks that are not followed;
  and an area-to-model diagram. A project without operations, and `--all`, keep
  the older feature-clustered view and full file dump
* Area mode: the area's operations (the lines of `.devmap/areas/<area>.md`),
  the files most of them go through, and an operation-to-model diagram
* File mode also lists the operations whose code was read from the file
* Print a text tree plus a Mermaid diagram in the terminal
* Write `.devmap/maps/[name].md` and `.devmap/maps/[name].mermaid`
* Warn when the snapshot is stale
* Emit one structured JSON document when `--json` is passed

### Rules

* Never expand a cycle in the tree — mark it `(cycle)` instead of recursing
* An ambiguous suffix match is an error with the candidate list, not a guess
* Project mode stays curated by default; it does not attempt a full
  file-level dump of large projects
* "no check found" does not mean public: global middleware is only noted

---

## `devmap flow`

Trace how a feature or API route works end to end. For a route, procedure
or action, `devmap flow "<operation>"` is the same as
`devmap trace "<operation>" --diagram`.

### Purpose

`devmap flow` renders the temporal view of a codebase — the ordered
"what happens in what order" — complementing `devmap map`'s spatial view.
It should help answer:

> How does this feature work from start to finish?

### Usage

```bash
devmap flow                    # curated top flows from the snapshot
devmap flow --all              # uncapped: also medium-confidence features and non-API routes
devmap flow authentication     # one specific flow (case-insensitive; falls back to the uncapped list when it isn't curated)
devmap flow --json
```

### Responsibilities

* Read `.devmap/snapshot.json`
* Default (no `--all`): render `snapshot.flows` exactly as computed by
  `devmap analyze` — no re-ranking, no re-scan of disk
* `--all`: rebuild the flow set from the snapshot's `features`, `routes`,
  `fileIndex`, and `fileGraph` with lower-confidence features and non-API
  routes included and no caps — still no re-scan and no re-run of `analyze`
* Resolve the target against flow names (exact, then a unique partial
  match; ambiguous or unknown targets are errors with a hint)
* Per flow, write `.devmap/flows/[name].md` and
  `.devmap/flows/[name].mermaid`
* Optional AI narration: when a provider API key is configured, turn the
  already-verified step list into one short flowing paragraph per flow.
  Falls back to the plain step list for that flow only if the call fails
* Print a short index of flows written (name + purpose) when no target and
  more than one flow is written
* Warn when the snapshot is stale
* Emit one structured JSON document when `--json` is passed

### Rules

* Default view stays curated — `snapshot.flows` is already the capped set;
  `--all` is the only way to reveal the larger pool
* Narration never re-reads source files — it only sends the structured
  step list, so the AI call stays small
* A failed narration on one flow never aborts the whole command
* Never call AI when no API key is configured — print a single note instead

---

## `devmap explain`

Ask what a specific file, feature, or function does. This is DevMap's first
on-demand, question-driven interaction: everything else ships static
pre-rendered views, this answers one question about one part of the codebase.

### Purpose

> What does `lib/auth.ts` do? What is `Authentication`? How does
> `createSession` work?

### Usage

```bash
devmap explain lib/auth.ts          # file mode
devmap explain Authentication       # feature mode (if detected)
devmap explain createSession        # function mode (resolved via topFunctions)
devmap explain --write <target>     # also persist to .devmap/explain/<name>.md
devmap explain --json <target>      # machine-readable JSON result
```

The `<target>` argument is required.

### Responsibilities

* Read `.devmap/snapshot.json`
* Resolve the target in order: exact feature name → exact file path → unique
  file-path suffix → unique top-level function name (case-insensitive);
  ambiguous or unknown targets are errors with a hint
* Require an AI provider API key — fail fast with `devmap init` guidance when
  none is configured (no graceful degradation; the answer is the command)
* Build question context with `buildQuestionContext` (existing keyword /
  intent / ranking logic, reused unchanged)
* Stream the prose answer to the terminal when not `--json`
* Print a `Context files:` line listing which files fed the answer
* `--write`: persist the answer to `.devmap/explain/<slug>.md`
* Emit one structured JSON document when `--json` is passed

### Rules

* No caching of explain results
* Do not catch provider request failures — let them surface loudly through
  the standard error handler
* Without `--write`, output is terminal-only — asking a question should not
  create a permanent artifact every time

---

## `devmap mcp`

Run DevMap as an MCP (Model Context Protocol) server over stdio, so AI agents
can query the project map with tool calls. Full reference: [mcp.md](./mcp.md).

### Purpose

> Let an agent ask "what does this feature touch?" or "what breaks if I change
> this file?" without reading the whole repository first.

### Usage

```bash
devmap mcp                       # serve the project in the current folder
devmap mcp --root <path>         # serve another project
devmap mcp --auto-refresh        # rebuild a stale or missing snapshot before answering
devmap mcp --allow-ai            # let analysis use the AI provider; adds devmap_explain
```

Clients start it for you; see [mcp.md](./mcp.md#client-setup) for Claude Code,
Cursor, opencode and Codex.

### Responsibilities

* Serve tools over stdio: `devmap_overview`, `devmap_trace`, `devmap_data`,
  `devmap_map`, `devmap_flow`, `devmap_routes`, `devmap_impact`, `devmap_find`,
  `devmap_analyze`, and `devmap_explain` (only with `--allow-ai`)
* Serve resources (`devmap://snapshot`, `devmap://devmap-md`,
  `devmap://feature/{id}`) and prompts (`devmap_onboard`, `devmap_plan_change`)
* Answer from `.devmap/snapshot.json`; every result reports `snapshot.stale`
* Never print to stdout except the protocol stream; logs go to stderr

### Rules

* Read-only, except `devmap_analyze` (and `--auto-refresh`), which write only
  inside `.devmap/`
* Static by default: no AI provider is contacted, and the AI config is not read,
  unless `--allow-ai` is set
* `--auto-refresh` is off by default: a question never writes to disk
* Analysis takes `.devmap/analyze.lock` (as does `devmap analyze`) so two analyses
  do not write the snapshot at once
* `devmap mcp` has no `--json` flag; its output is the protocol

---

## `devmap doctor`

Run diagnostics for DevMap setup.

### Purpose

`devmap doctor` helps users debug setup issues and provides copy-pasteable diagnostic output for bug reports.

### Usage

```bash
devmap doctor
```

### Checks

* DevMap version
* Node.js version
* Package manager
* Provider configuration
* API key status
* Selected model, annotated with its source: `(project override)` when a
  `.devmap/config.local.json` model is active, `(global)` otherwise
* Snapshot status and age (`up to date` or `stale`)
* MCP server self-check: the server is started in-process and its tools are listed
  (nothing is written, stdio is not touched)
* MCP clients: which of `opencode.json`, `.mcp.json` and `.cursor/mcp.json`
  already register `devmap`
* Project detection
* OS/platform
* Permission issues

A missing API key is not an issue because AI is optional; it is reported as a
note with the command that fixes it (`devmap config key`). A failing MCP
self-check is an issue.

### Output — No Issues

```txt
DevMap Doctor

DevMap              <installed version>
Node.js             v22.x.x
OS                  win32/x64
Project             my-app
Framework           next.js
Workspace Frameworks express
Package Manager     npm
Provider            groq
Config              exists
Snapshot            valid
Snapshot age        up to date
MCP server          ready (9 tools)
MCP clients         opencode
API key             valid
Model               openai/gpt-oss-20b (project override)

No issues found.
```

### Output — Issues Found

```txt
DevMap Doctor

DevMap              <installed version>
Node.js             v22.x.x
OS                  win32/x64
Project             my-app
Framework           next.js
Workspace Frameworks express
Package Manager     npm
Provider            groq
Config              exists
Snapshot            valid
Snapshot age        stale
MCP server          failed
MCP clients         none registered
API key             invalid or unreachable
Model               openai/gpt-oss-20b (global)

Notes

The code changed since the last analysis. Run devmap analyze, or let your agent call devmap_analyze.
No agent is registered for the MCP server. Run: devmap init --mcp opencode|claude|cursor

Issues

The MCP server failed its self-check: <reason>.
```

### Rules

* Output must be readable
* Errors must be actionable
* Do not expose raw stack traces
* Mention what command the user should run next

---

## `devmap config key`

Set or replace the AI provider API key. AI is optional, so this is how a key
gets added after `devmap init` was run without one.

```bash
devmap config key                    # reads GROQ_API_KEY / OPENROUTER_API_KEY, else prompts
devmap config key gsk_xxx
devmap config key sk-or-xxx --provider openrouter
```

The key is validated against the provider before it is saved. The configured
provider and model are kept; with no config yet it defaults to Groq and
automatic model routing. A custom endpoint needs `devmap init` first because it
needs a base URL.

---

## `devmap config model`

Set a global model override for AI-powered commands.

### Usage

```bash
devmap config model qwen/qwen3.6-27b
devmap config model openai/gpt-oss-120b
devmap config model auto
devmap config model qwen/qwen3.6-27b --local
```

`auto` restores command-based routing:

* `analyze` / `explain`: primary `openai/gpt-oss-20b` → `qwen/qwen3.6-27b` → `openai/gpt-oss-120b`
* `flowNarration`: primary `openai/gpt-oss-20b` → `openai/gpt-oss-120b`

`--local` writes `.devmap/config.local.json` in the current project instead of
the global `~/.devmap/config.json`. Only `model` can be set locally: provider
and API key always stay global and are never read from the project config.
Existing local model overrides are used by `analyze`, `flow`, and reported by
`doctor` as `(project override)`. Without a local override, commands use the
global model (reported as `(global)`). `.devmap/` is gitignored, so local
overrides are never committed.

For Groq, `devmap init` lists available models after API-key validation. Pick a
model with the arrow keys and press Enter. The selected model is stored in the
global config.

For OpenRouter, `devmap init` prompts with:

```txt
OpenRouter model [openrouter/free]:
```

Press Enter for the free router, or type any free or paid OpenRouter model ID.
The typed model is stored as the primary choice and is not silently replaced.
`devmap config model auto` restores `openrouter/free` for OpenRouter.

Automatic routing also uses ordered fallback chains:

* `analyze` / `explain`: `qwen/qwen3.6-27b`, then `openai/gpt-oss-120b`
* `flowNarration`: `openai/gpt-oss-120b`

DevMap advances after model-unavailable and transient provider responses. For
rate limits, it first retries the current model three times with exponential
backoff. Invalid API keys stop immediately instead of wasting requests on the
rest of the chain.

The command preserves the configured provider and API key. DevMap must be
initialized before changing the model.

---

## Global Flags

Available globally:

```bash
devmap --version
devmap --help
devmap [command] --help
```

Available for supported commands:

```bash
devmap [command] --json
devmap [command] --no-color
```

### Flag Purpose

| Flag         | Purpose                         |
| ------------ | ------------------------------- |
| `--version`  | Print DevMap version            |
| `--help`     | Print help                      |
| `--json`     | Output machine-readable JSON    |
| `--no-color` | Disable colored terminal output |

### JSON Contract

Use `--json` when DevMap is called by an AI agent, script, CI job, or editor
integration.

```bash
devmap init --json
devmap analyze --json
devmap trace <target> --json
devmap data <model> --json
devmap onboarding --json
devmap map --json
devmap flow --json
devmap explain <target> --json
devmap doctor --json
devmap config model auto --json
```

Contract:

* stdout contains exactly one JSON document
* ANSI codes and terminal decoration are disabled
* progress sections and Markdown rendering are omitted
* AI responses are buffered instead of streamed
* runtime failures return a JSON object with `status`, `error`, and optional `hint`
* `devmap mcp` is the exception: it has no `--json` flag because stdout is the
  MCP protocol stream
* `init --json` never prompts; without `GROQ_API_KEY`, `OPENROUTER_API_KEY` or an
  existing API key it skips AI setup (`aiConfigured: false`)
* package-manager wrapper warnings may appear on stderr and are not part of the
  DevMap JSON document

`analyze --json` returns the project snapshot. `trace --json` returns the matching
operations as structured cards (`ids`, `operations`, `shared`, `notes`), `data
--json` returns `models` or one model's `usage`, and both carry
`snapshot.stale`. `onboarding --json` returns guide
metadata and Markdown. `doctor --json` returns diagnostics and issues as
structured fields.

---

## Future Commands

The following commands are planned after MVP.

They are not part of the current MVP command scope.

| Command           | Purpose                                     |
| ----------------- | ------------------------------------------- |
| `devmap features` | Detect implemented project features         |
| `devmap docs`     | Generate project documentation              |
| `devmap deadcode` | Detect unused files, exports, and functions |
| `devmap report`   | Generate project health report              |
| `devmap watch`    | Auto-update snapshot on file changes        |
| `devmap visual`   | Generate architecture diagram               |

Command behavior belongs in `docs/commands.md`.

Implementation details belong in `docs/architecture.md`.
