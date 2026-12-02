# DevMap

[![npm version](https://img.shields.io/npm/v/@flaid/devmap)](https://www.npmjs.com/package/@flaid/devmap)
[![license](https://img.shields.io/npm/l/@flaid/devmap)](https://github.com/itsflaid/devmap/blob/main/LICENSE)
[![node](https://img.shields.io/node/v/@flaid/devmap)](https://nodejs.org)

**Analyze once. Reuse context everywhere.** A CLI that maps your codebase for
developers and AI agents: what each endpoint, page and action does, plus entry
points, critical files, features and routes.

[Documentation](https://devmap-web.vercel.app/docs) ·
[Website](https://devmap-web.vercel.app) ·
[GitHub](https://github.com/itsflaid/devmap)

Every new AI chat about your code starts from zero — you re-explain
the same codebase every time. DevMap fixes that.

It's a CLI that combines static analysis with optional AI
interpretation to build a structured, reusable understanding layer
of your project — once. That layer (the operation map,
`.devmap/index.json`, feature maps, `DEVMAP.md`) is what you and any AI
agent read afterward, instead of re-scanning or re-pasting the whole repo. Full repo
source stays local — nothing gets sent wholesale to the AI model.

## Install

```bash
npm install --global @flaid/devmap
```

Or run without a global install:

```bash
npx @flaid/devmap --help
```

## Requirements

- Node.js 22.12 or newer
- An API key for an AI provider: Groq, OpenRouter, or any custom
  OpenAI-compatible endpoint

Static analysis still works when AI is not configured.

## Quick Start

Run these commands from the root of the project you want to understand:

```bash
devmap init
devmap analyze
devmap trace /api/users       # what does this route check, read and write?
devmap data User              # which operations touch this model?
devmap onboarding
devmap doctor
```

`devmap init` selects a provider, validates its key, stores configuration locally, prepares
`.devmap/`, generates `DEVMAP.md`, and integrates with `AGENTS.md` safely.

## AI Provider Setup

Choose Groq, OpenRouter, or a custom OpenAI-compatible endpoint with the arrow
keys during:

```bash
devmap init
```

Groq keys are available at https://console.groq.com/keys. OpenRouter keys are
available at https://openrouter.ai/keys.

For custom endpoints, DevMap asks for the base URL (prefilled with
`http://localhost:20128/v1`) and lists the models your server exposes, so any
OpenAI-compatible self-hosted gateway works out of the box.

For OpenRouter, DevMap prompts:

```txt
OpenRouter model [openrouter/free]:
```

Press Enter to use the free router, or type any free or paid OpenRouter model
ID. The selected model is saved and used as the primary choice.

For non-interactive Groq setup:

```bash
GROQ_API_KEY="your-key" devmap init
```

On PowerShell:

```powershell
$env:GROQ_API_KEY="your-key"
devmap init
Remove-Item Env:GROQ_API_KEY
```

For non-interactive OpenRouter setup:

```bash
OPENROUTER_API_KEY="your-key" devmap init
```

The key is stored locally in `~/.devmap/config.json`. Requests go directly from
your machine to the selected provider. DevMap does not send the key to a
DevMap-owned server.

## Commands

```bash
devmap init
devmap analyze
devmap analyze --fresh
devmap trace                  # list operations
devmap trace <route|file>     # one endpoint, page, procedure or action
devmap data                   # models with read and write counts
devmap data <model> --writes
devmap map                    # the areas of the project
devmap map <area-or-file>     # one area, or one file and the operations that read it
devmap trace <route> --diagram # a card as a sequence diagram
devmap flow                   # curated top flows
devmap flow <feature-or-route>  # a route, procedure or action is drawn like trace --diagram
devmap explain <target>       # file, feature, or function
devmap onboarding --write
devmap onboarding --write --language id
devmap doctor
devmap config model auto
devmap mcp                    # run as an MCP server
```

Groq and OpenRouter use the model selected during init. Change either
provider's model with:

```bash
devmap config model <model-id>
devmap config model auto
```

## Operation Map

```txt
$ devmap trace "POST /api/snippets/[id]/copy"

POST /api/snippets/[id]/copy
  file     apps/web/src/app/api/snippets/[id]/copy/route.ts:5
  access   requireUserId (apps/web/src/lib/apiAuth.ts) -> 401
  reads    Snippet.findFirst [where id, userId]  :10
  writes   Snippet.update [where id]  :16
  errors   401, 404
  used by  apps/web/src/components/snippet/shared/CopyButton.tsx, ...
  screens  /dashboard, /explore, /share/[shareId], /workspaces/[id]
```

Cards come from static reading of JavaScript and TypeScript. They cover the routes
of the supported stacks, tRPC procedures, pages and server actions, with data
access through Prisma, Drizzle, TypeORM and Supabase. `no check found` does not
mean a route is public: global middleware and hooks are only noted. See
[what a card covers and what it misses](https://github.com/itsflaid/devmap/blob/main/docs/commands.md#devmap-trace).

## MCP Server

`devmap mcp` runs DevMap as a [Model Context Protocol](https://modelcontextprotocol.io)
server over stdio. An AI agent asks the project map questions with tool calls,
instead of reading a whole context file up front.

```bash
devmap analyze
claude mcp add devmap -- npx -y @flaid/devmap mcp
```

Other clients launch the same command (`npx -y @flaid/devmap mcp`) as a stdio server:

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

Tools: `devmap_overview`, `devmap_trace`, `devmap_data`, `devmap_map`,
`devmap_flow`, `devmap_routes`, `devmap_impact`, `devmap_find`, `devmap_analyze`
and, only with `--allow-ai`, `devmap_explain`.

The server is read-only and static by default: no AI provider is contacted unless
you start it with `--allow-ai`, and it only writes inside `.devmap/` when the agent
calls `devmap_analyze` or you start it with `--auto-refresh`. Every answer reports
whether the snapshot is stale. See the
[MCP guide](https://github.com/itsflaid/devmap/blob/main/docs/mcp.md) for client
setup and tool inputs.

## Generated Context

DevMap generates:

- `.devmap/index.json` for lightweight AI-agent navigation
- `.devmap/areas/*.md` with one line per operation, grouped by URL, router or folder
- `.devmap/features/*.json` for focused feature maps and source priority
- `.devmap/snapshot.json` for the full structured project analysis archive,
  including the operation map
- `DEVMAP.md` for human and AI-agent usage guidance
- a small DevMap block in `AGENTS.md` only after confirmation when the file
  already exists

Existing `AGENTS.md` and `DEVMAP.md` files are never overwritten.

## For AI Agents

Read `.devmap/index.json` first. For work on an endpoint, page, action or data
model, run `devmap trace` or `devmap data` and open the lines they name. For
anything else, open the relevant feature map and inspect its `sourcePriority`
files. Use `.devmap/snapshot.json` only when that is insufficient.

Use `--json` for scripts, editors, CI, or AI agents:

```bash
devmap analyze --json
devmap trace /api/users --json
devmap onboarding --json
devmap doctor --json
```

JSON mode writes one parseable JSON document to stdout without ANSI colors,
terminal decoration, or streamed partial output.

## Supported Stacks

- Frontend: Next.js, Astro, SvelteKit, Nuxt, Remix, React Router v7, TanStack Router/Start, Expo Router, SolidStart, Qwik City, Angular, React, Vue, Svelte
- Backend: Express, NestJS, Fastify, Hono, Elysia, Koa, AdonisJS

Detection covers the full list above; Next.js and Express receive the deepest
analysis. Multi-package workspaces are classified per project type, so a
monorepo containing a CLI and a web app is reported as both.

## Privacy

- Project analysis runs locally before AI interpretation.
- Full repository source is not sent to the selected provider.
- `.env` files and common generated directories are ignored.
- API keys are stored locally and should never be committed.

## Links

- Repository: https://github.com/itsflaid/devmap
- Issues: https://github.com/itsflaid/devmap/issues
- Changelog: https://github.com/itsflaid/devmap/blob/main/CHANGELOG.md

## License

MIT
