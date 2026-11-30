---
title: "DevMap Docs: install, commands and supported frameworks"
description: "Install DevMap, run devmap init and analyze, ask what an endpoint reads and writes with devmap trace and devmap data, and use it with AI agents over MCP. Commands, supported JS/TS frameworks and privacy."
---

# DevMap Docs

## Quick Start

```bash
npm install -g @flaid/devmap
# or
pnpm add -g @flaid/devmap
# or run without installing
npx @flaid/devmap analyze
```

Requirements: Node.js 22.12+

```bash
devmap init
devmap analyze
devmap trace                     # list endpoints, procedures, pages and actions
devmap trace "POST /api/users"   # what that one checks, reads and writes
devmap data User                 # which of them touch a model
```

---

## Operation map

`devmap analyze` builds a card for each endpoint, tRPC procedure, page and server
action it finds: what can turn the request away, what data it reads and writes,
what it can answer and who calls it. Ask for one before changing it.

### `devmap trace [target]`

```bash
devmap trace                                  # list the operations
devmap trace "POST /api/snippets/[id]/copy"   # one operation
devmap trace /api/snippets                    # every method of a path
devmap trace post.create                      # a tRPC procedure
devmap trace src/app/api/users/route.ts       # operations declared in a file
```

From a real Next.js project, with one line shortened:

```txt
POST /api/snippets/[id]/copy
  file     apps/web/src/app/api/snippets/[id]/copy/route.ts:5
  access   requireUserId (apps/web/src/lib/apiAuth.ts) -> 401
  reads    Snippet.findFirst [where id, userId]  :10
  writes   Snippet.update [where id]  :16
  calls    requireUserId (apps/web/src/lib/apiAuth.ts)
  errors   401, 404
  used by  apps/web/src/app/share/[shareId]/SharePageClient.tsx, ...
  screens  /dashboard, /explore, /share/[shareId], /workspaces/[id]

note: apps/web/src/proxy.ts runs before matching requests; its checks are not in the cards.
```

| Line | Meaning |
|---|---|
| `file` | Where the handler is declared |
| `wrapped` | Higher-order functions, procedure bases and middleware around the handler |
| `access` | Calls that can turn the request away or read the session, with the statuses they answer. `check in handler` means the handler refuses requests itself |
| `reads`, `writes` | Model and method, the keys of the filter, and the line. `[no where]` is a Prisma query without `where` |
| `calls` | Project functions the handler calls |
| `errors` | Status or error codes raised along the way |
| `used by`, `screens` | Files that call the operation, and pages whose imports reach those calls |
| `uses api` | For a page, the operations its code calls |
| `partial` | Where reading stopped |

### `devmap data [model]`

```bash
devmap data                    # every model with read and write counts
devmap data Snippet            # who reads and writes it
devmap data Snippet --writes   # writes only (or --reads)
```

Both commands read the snapshot, never call AI and never write files. Data access
is read from Prisma, Drizzle, TypeORM repositories and Supabase `.from()`; raw SQL
is listed without table names.

### What a card can miss

Cards come from static reading of JavaScript and TypeScript. Treat them as places
to check, not as proof.

- `no check found` does not mean a route is public. Global middleware, proxy files,
  hooks and NestJS `MiddlewareConsumer` are only noted
- Only literal filter keys are read
- Calls are followed 6 deep, and code behind an interface is not followed
- Client URLs assembled at runtime are not matched to their endpoint
- Nuxt auto-imported server utilities are not followed
- `screens` and `uses api` are based on imports, so a shared provider can widen them

A snapshot made by an older version has no operation map: run
`devmap analyze --fresh`.

---

## Supported frameworks

DevMap detects your stack from `package.json` first (highest confidence),
and falls back to file-structure heuristics only when that's missing or
incomplete.

**Full support** — framework detection *and* route mapping:
- Next.js (App Router and Pages Router)
- Astro
- Nuxt
- SvelteKit
- Remix
- React Router v7 (framework mode)
- TanStack Router and TanStack Start
- Expo Router
- SolidStart
- Qwik City
- Angular
- Express
- Fastify
- Hono
- Elysia
- Koa
- AdonisJS
- Nest (NestJS)

**SPA client-side routing** — framework detected, and routes declared in the
client-side router (React Router, Vue Router, svelte-routing,
svelte-spa-router) surface as features:
- React (Create React App, Vite)
- Vue
- Svelte

**Databases & ORMs:**

| Database layer | Schema (entities) | Reads and writes in the operation map |
|---|---|---|
| Prisma | Fields and relations | Yes |
| Drizzle | Columns and foreign keys | Yes |
| TypeORM | Detected only | Repository calls |
| Supabase | Detected only | `.from()` queries |
| Raw SQL (`pg`, `mysql2`, `better-sqlite3`) | Table names | Listed without table names (Prisma raw queries) |
| Mongoose | Detected only | No |

**Anything else** (Laravel, Django, Go, ...): DevMap still
scans your files, dependencies, and import graph — you just won't get
framework-specific route detection. `analyze` will report the framework
as `unknown` rather than guessing wrong.

Don't see your framework? [Open an issue](https://github.com/itsflaid/devmap/issues) —
route detectors are the easiest part of the codebase to extend.

## Privacy & data

**Without an API key configured:** DevMap runs 100% locally. Zero network
calls. `init`, `map`, `trace`, `data` and `doctor` never send project data —
`map`, `trace` and `data` never touch the network; `init` only validates your key against the provider's
API, `doctor` only checks connectivity.

**With an API key configured**, here's exactly what leaves your machine,
command by command:

| Command | Sends to your AI provider | Sends raw source code? |
|---|---|---|
| `analyze` | File paths, export/import names, feature references — structural metadata only | No |
| `flow` | The traced step list (files + purpose labels), for narration | No |
| `explain <target>` | The specific file or feature you asked about | Yes — just that one target |
| `onboarding`, `trace`, `data` | Nothing — pure static analysis (reads the snapshot locally) | No |
| `init`, `map`, `doctor` | Nothing project-related | No |

Your whole codebase is never bulk-uploaded to generate the snapshot —
only `explain` sends actual file contents, and only for the single
file or feature you named in the command.

---

## 1. Setup — `devmap init`

Run once per machine/project.

- Choose provider: **Groq** (free-tier, default) or **OpenRouter**
- Enter API key — or set `GROQ_API_KEY` / `OPENROUTER_API_KEY` as an env var to skip the prompt entirely
  - Groq keys: console.groq.com/keys
  - OpenRouter keys: openrouter.ai/keys
- Pick a model — Groq shows a live model list to choose from; OpenRouter defaults to `openrouter/free`, or type any model ID
- Saves config to `~/.devmap/config.json`
- Creates `.devmap/`, adds it to `.gitignore`
- Generates `DEVMAP.md`, offers to update `AGENTS.md` (never overwrites — asks before appending)

---

## 2. Analyze your project — `devmap analyze [target]`

The core command. Scans the project and builds `.devmap/snapshot.json` — detects framework, routes, API routes, entry points, critical files, dependencies, external services, builds the [operation map](#operation-map) and generates feature-level navigation.

```bash
devmap analyze
devmap analyze --fresh     # ignore cache, re-run from scratch
devmap analyze --json      # machine-readable output
```

Generates:

| File | Purpose |
|---|---|
| `.devmap/index.json` | Compact entry point for AI agents, including how to query the operation map |
| `.devmap/features/*.json` | One file per detected feature |
| `.devmap/snapshot.json` | Full project intelligence, including the operation cards — source of truth |

---

## 3. Using DevMap with AI agents

This is the core value prop: instead of an agent exploring the repo cold every session, it reads structured context DevMap already computed.

Recommended reading order for agents (also written into `DEVMAP.md` / `AGENTS.md`):

```
.devmap/index.json → devmap trace / devmap data → the files and lines they name
```

When a task isn't about an endpoint, page, action or data model, the agent opens the
relevant feature map, and `snapshot.json` only as a last resort. `devmap init` does
not rewrite an `AGENTS.md` block or a `DEVMAP.md` that already exists; `index.json`
is regenerated by every `analyze`, so older projects are still pointed to the map.

Works with Claude Code, OpenAI Codex, Gemini CLI, Cursor, GitHub Copilot, and any agent that can read files or consume `--json` output.

### Use it as an MCP server

`devmap mcp` runs DevMap as a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio. Instead of reading a context file at the start, the agent calls a tool and gets just the part it needs: compact text from `devmap_trace` and `devmap_data`, JSON from the other tools. Analyze once, then register the server:

```bash
devmap analyze
claude mcp add devmap -- npx -y @flaid/devmap mcp
```

Other clients launch the same command (`npx -y @flaid/devmap mcp`). For Cursor, Codex, opencode and any stdio client:

```json
{
  "mcpServers": {
    "devmap": {
      "command": "npx",
      "args": ["-y", "@flaid/devmap", "mcp"]
    }
  }
}
```

Most clients start the server in the folder you opened. If yours does not, add `--root /absolute/path/to/project`. The first `npx` download can exceed a client's startup timeout, so after `npm install -g @flaid/devmap` use `devmap` as the command with `mcp` as the argument.

| Tool | What it does |
|---|---|
| `devmap_overview` | Framework, entry points, critical files, features and flows. Start here |
| `devmap_trace` | What one endpoint, procedure, page or action checks, reads, writes and answers |
| `devmap_data` | Which operations read and write a data model |
| `devmap_map` | Dependency map of the project, one feature or one file |
| `devmap_flow` | Follow a feature or API request through its files |
| `devmap_routes` | List page and API routes |
| `devmap_impact` | What is affected if a file changes |
| `devmap_find` | Find features, files and routes by keyword |
| `devmap_analyze` | Re-analyze and refresh the snapshot, writing only inside `.devmap/` |
| `devmap_explain` | AI explanation of a file, feature or function. Only with `--allow-ai` |

The server is read-only by default and runs static analysis only. Every answer says whether the snapshot is stale, so the agent knows when to refresh. Full client setup and tool inputs: [docs/mcp.md](https://github.com/itsflaid/devmap/blob/main/docs/mcp.md).

---

## Why not just point my AI agent at the repo?

Fair question — most coding agents can already read your repo directly.
A few reasons teams still run `devmap analyze` first:

- **Reusable across sessions and tools.** The snapshot is a file on disk.
  Every new agent session — or a teammate's session, or a different
  agent entirely — starts from it instead of re-exploring the repo cold.
- **Provider-agnostic.** The snapshot isn't tied to one vendor's
  indexing. Switch agents or providers and the context comes with you.
- **Deterministic.** Static analysis produces the same structural map
  every time. An agent re-exploring a repo from scratch can come back
  with a slightly different picture session to session.
- **Works without AI at all.** `devmap map` and `devmap analyze` (no key
  configured) are pure static analysis — useful on their own, with or
  without an agent in the loop.
- **Cheaper cold starts.** An agent exploring a large repo blind burns
  tokens just finding its footing. DevMap computes that once; every
  session after reads the answer instead of re-deriving it.

None of this replaces your agent — DevMap hands it a map instead of a
blank page.

---

## 4. Command reference

### `devmap onboarding` (alias: `devmap onboard`)

Turns the snapshot into a "where do I start reading this project?" guide.

```bash
devmap onboarding
devmap onboarding --write                # writes ONBOARDING.md
devmap onboarding --write --language id  # en | id
devmap onboarding --json
```

### `devmap map [feature|file]`

Dependency map — spatial view. No AI call, pure traversal of the already-computed snapshot graph.

```bash
devmap map                    # curated, feature-clustered project map
devmap map authentication     # one feature
devmap map src/lib/auth.ts    # one file — what it uses / what uses it
devmap map --all              # untruncated
devmap map --depth <n>        # override traversal depth
```

### `devmap flow [target]`

Execution flow through files — temporal view, complements `map`. For what a single request checks and touches, use `devmap trace`.

```bash
devmap flow                   # curated top flows
devmap flow authentication
devmap flow --all             # include lower-confidence features + non-API routes
```

With a configured API key, each flow's verified step list also gets a short AI-narrated paragraph.

### `devmap explain <file|feature|function>`

Targeted, in-depth explanation of one thing — not a whole-codebase dump.

```bash
devmap explain src/lib/auth.ts
devmap explain "authentication feature"
devmap explain createWorkspace
devmap explain src/lib/auth.ts --write   # also saves to .devmap/explain/<slug>.md
```

Explains what the target does, what it imports, what imports it, and why it's critical. Uses AI, but scoped to just that one target — so it stays fast and cheap even on large codebases. Without `--write`, the answer only prints to the terminal.

### `devmap doctor`

Diagnostics for a broken setup. Checks DevMap version, Node version, provider/API key/model status, snapshot state, OS/platform. Always points to the next command to run.

```bash
devmap doctor
```

### `devmap mcp`

Runs DevMap as an MCP server over stdio. Started by your agent's client, not by hand. See [Use it as an MCP server](#use-it-as-an-mcp-server).

```bash
devmap mcp [--root <path>] [--auto-refresh] [--allow-ai]
```

| Flag | Default | Effect |
|---|---|---|
| `--root <path>` | current folder | Project root that contains `.devmap/snapshot.json` |
| `--auto-refresh` | off | Re-analyze when the snapshot is stale or missing, before answering |
| `--allow-ai` | off | Let analysis use your AI provider and expose `devmap_explain` |

stdout carries the JSON-RPC stream only. Logs go to stderr.

### `devmap config model <model-id|auto>`

Override the model used for AI-powered commands, or restore automatic routing.

```bash
devmap config model llama-3.1-8b-instant
devmap config model auto
devmap config model llama-3.1-8b-instant --local
```

`--local` writes to `.devmap/config.local.json` in the current project instead of the global `~/.devmap/config.json`. Only `model` can be set locally, provider and API key always stay global.

---

## 5. Generated files reference

| File | Purpose |
|---|---|
| `DEVMAP.md` | Human + AI instructions for using DevMap in this repo |
| `AGENTS.md` | Points AI agents to DevMap's navigation contract |
| `.devmap/index.json` | AI agent entry point |
| `.devmap/features/*.json` | Feature-level navigation |
| `.devmap/snapshot.json` | Full project intelligence and the operation cards, source of truth |
| `.devmap/analyze.lock` | Temporary lock while `analyze` or the MCP server re-analyzes, removed when done |
| `.devmap/maps/*` | `devmap map` output (`.md` + `.mermaid`) |
| `.devmap/flows/*` | `devmap flow` output (`.md` + `.mermaid`) |
| `.devmap/config.local.json` | Optional per-project model override, not committed (`.devmap/` is gitignored) |
| `ONBOARDING.md` | `devmap onboarding --write` output |

---

## 6. Scripting & CI — `--json`

Every command supports `--json`: exactly one JSON document on stdout, no ANSI/decoration, no streaming. Runtime failures return `{ status, error, hint }` instead of a thrown error — safe to parse in agents, scripts, or CI jobs.

---

## 7. Troubleshooting

Straight from `devmap doctor`'s real checks:

- **API key invalid or missing** → run `devmap init` again, or set `GROQ_API_KEY` / `OPENROUTER_API_KEY`
- **Snapshot missing or corrupt** → `devmap analyze --fresh`
- **Model unavailable** → `devmap init` or `devmap config model <model-id>`
- **Node version unsupported** → upgrade to Node.js 22.12+
- **`trace` says there is no operation map** → the snapshot is from an older version: `devmap analyze --fresh`
- **MCP client times out on start** → install globally (`npm install -g @flaid/devmap`) and use `devmap` with the argument `mcp` instead of `npx`
- **MCP answers say `stale: true`** → ask the agent to call `devmap_analyze`, or start the server with `--auto-refresh`

---

## See it in action

A small Next.js + Prisma app — a todos API route, a page, one component:

```
$ devmap analyze

DevMap Analyze
────────────────────────────────────────────────────────
◆ Scanning ~/sample-todo-app
Project              sample-todo-app
Framework            nextjs
Language             typescript
Files                9
Lines                117
Operations           4

Entry Points
────────────────────────────────────────────────────────
◆ app/layout.tsx
◆ app/page.tsx
◆ app/todos/page.tsx
◆ app/api/todos/route.ts

Routes
────────────────────────────────────────────────────────
◆ / -> app/page.tsx
◆ /api/todos -> app/api/todos/route.ts
◆ /todos -> app/todos/page.tsx

Features
────────────────────────────────────────────────────────
◆ Home
◆ Todo

Database
────────────────────────────────────────────────────────
◆ Prisma
◆ Snapshot saved to .devmap/snapshot.json
◆ Agent navigation saved to .devmap/index.json and .devmap/features/
Ask the operation map: devmap trace <route or file>, devmap data <Model>
AI architecture interpretation is not configured. Run devmap config key to enable it.

$ devmap trace /api/todos

DevMap — trace: /api/todos
────────────────────────────────────────────────────────
GET /api/todos
  file     app/api/todos/route.ts:4
  access   no check found
  reads    Todo.findMany [no where]  :5
  used by  components/TodoList.tsx

POST /api/todos
  file     app/api/todos/route.ts:9
  access   no check found
  writes   Todo.create  :11
```

That produces a 19 KB `snapshot.json`. The routes and database sections
are pulled straight from it:

```json
{
  "framework": "nextjs",
  "routes": [
    { "path": "/", "file": "app/page.tsx", "kind": "page" },
    {
      "path": "/api/todos",
      "file": "app/api/todos/route.ts",
      "kind": "api",
      "methods": ["GET", "POST"]
    },
    { "path": "/todos", "file": "app/todos/page.tsx", "kind": "page" }
  ],
  "database": {
    "provider": "Prisma",
    "files": ["prisma/schema.prisma"]
  },
  "features": [
    {
      "name": "Todo",
      "purpose": "Frontend page under \"todos\".",
      "files": ["app/api/todos/route.ts", "app/todos/page.tsx"],
      "confidence": "high"
    }
  ]
}
```

No API key was set for this run — everything above is pure static
analysis. [Browse the full snapshot and try it yourself](https://github.com/itsflaid/devmap/tree/main/examples/todo-app).
