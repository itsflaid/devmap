# Changelog

All notable changes to DevMap are documented in this file.

## [Unreleased]

### Planned

- Go, Java, C# and PHP (PSR-4) import resolution, after JS/TS is mature
- Public benchmark results
- Feedback-driven fixes from the `0.2.0` beta

## [0.12.0] - 2026-12-23

### Added

- A page card lists the components it uses as a tree (layouts included) and the modules it reaches,
  and area files name the components of each page
- `devmap trace` (and `devmap_trace`) accepts a component name or any file a page reaches, and
  answers which pages and files use it, what it imports and which API it calls

### Changed

- A small site with two or more pages and nothing to group now has one area per page or endpoint
  instead of a single `other`

### Fixed

- Fastify routes written as a chain (`fastify.post(...).get(...)`, one per line) are detected; before,
  a plugin written that way had no routes
- A Fastify route from `register(plugin, { prefix })` now points at its handler in the plugin file,
  so its checks and data access are read instead of "handler not found"
- `fastify.addHook("preHandler" | "onRequest" | ..., auth)` counts as the access check of the routes
  of its own plugin and the plugins nested in it, and only of routes registered after it
- Nest `consumer.apply(AuthMiddleware).forRoutes(...)` counts for the routes it names literally (a
  path, `{ path, method }` or the controller); a call with `.exclude(...)` is still left out
- A chained route reports the line of its verb, not the line the chain starts on

## [0.11.1] - 2026-12-12

### Fixed

- A wrapper that verifies a signature (`verifySignatureAppRouter`, `verifySignature...`) is read as
  the operation's access check, so a signed webhook no longer shows "no check found"
- Area files no longer list on a page the reads it only inherits from a layout (a SvelteKit
  `+layout.server.ts` that loads for the owner made `/login` and `/help` read `Product`);
  `devmap trace` still shows them as "via layout"
- A Prisma `create`, `update` or `upsert` that writes related rows through `data` (`items: { create: [...] }`,
  also behind `...(flag && { ... })`) now lists the related model as written. Relation names come
  from the schema; `connect`, `disconnect` and `set` are not writes

## [0.11.0] - 2026-12-04

### Added

- Areas: every operation belongs to one group taken from its URL, tRPC router or folder
  (`operations[].area`). `devmap analyze` writes one Markdown file per area to
  `.devmap/areas/`, one line per operation, and `.devmap/index.json` lists the areas with the
  models they write
- `devmap trace --diagram` (MCP: `diagram`) draws a card as a Mermaid sequence diagram; steps are
  ordered by line only where the code gives the order
- Operations for projects with no endpoint: `command` (a CLI command written as
  `x.command("name").action(...)` or `new Command("name")`, a subcommand named after its parent) and
  `export` (a function exported from the files a package publishes as its root, up to 200). Commands
  are listed whatever else the repository holds; exports only when nothing else was found. Neither
  is called by a client, so they never show "no check found", and `operations.limits` says what is
  left out (classes, default and subpath exports; commands added with `addCommand`). A command whose
  name or parent cannot be told is left out, not guessed
- `operations[].files`: the files whose code was read for an operation
- `line` on an operation's checks and calls when they are written in its own file

### Changed

- `devmap map` without a target lists the areas of the project with what each writes and how
  many operations have no check found, and `devmap map <area>` lists one area. A file map also
  names the operations that read the file. Projects without operations, and `--all`, show entry
  points, critical files and the largest folders, or the full file dump
- `devmap onboarding` shows areas, "Trace these first" (the operation that creates each of the
  most written models) and "What the map can't see" instead of the feature table when the
  project has operations; its JSON gains `areas`, `traceFirst` and `mapLimits`
- `devmap_overview` lists the areas; `devmap_map` accepts an area name; the MCP instructions and
  prompts start from the map
- `devmap init` can replace only its own older block in `AGENTS.md`, after a confirmation; the
  block now starts from `devmap map`, `trace` and `data`, and `index.json` lists `map` and `diagram`
- `devmap flow` is an alias of `devmap trace --diagram`
- Snapshot schema is `"2"`: a snapshot written by 0.10 is reported as unsupported, run
  `devmap analyze --fresh`. `changeImpact[file].impacts` and `devmap_impact`'s `affectedOperations`
  hold operation ids instead of feature names
- Domain inference keeps only the domain, summary and ownership, and receives the area names; AI
  enrichment rewrites only file purposes. `--allow-ai` now only lets `devmap_analyze` and
  `--auto-refresh` use the provider
- The signal registry holds only service and AI-provider descriptors, and `devmap_find` hits are
  `operation`, `file` or `route`

### Removed

- Feature detection: `features` and `flows` in the snapshot, `FileIndexEntry.featureRefs`,
  `.devmap/features/*.json`, the `domainFeatures` the AI used to add, and the "What's inside"
  and "Key flows" sections of `devmap onboarding`. `devmap map <feature>` is gone; use an area
- `devmap explain` and the context builder behind it. Ask an agent, or read the card with
  `devmap trace`
- The MCP tools `devmap_flow` and `devmap_explain` (8 tools remain, none depends on `--allow-ai`)
  and the `devmap://feature/{id}` resource, replaced by `devmap://area/{id}`
- AI flow narration

### Fixed

- Two calls that run the same method through different objects are both listed on the card


## [0.10.0] - 2026-11-30

### Added

- Operation map in the snapshot (`operations`): one card for each endpoint, tRPC procedure, page and
  server action, with its file and line, wrappers, access checks, data reads and writes with their
  `where` keys, error codes, the UI files and pages that call it, and what could not be followed.
  Reads Prisma, Drizzle, TypeORM, Supabase and the presence of raw SQL. Features are unchanged.
  AdonisJS routes now carry the controller `action` and the `middleware` named where they are
  registered
- `devmap trace [target]` and `devmap data [model]`, and the MCP tools `devmap_trace` and
  `devmap_data` (9 tools, 10 with `--allow-ai`)
- A warning when much of the source is in a language DevMap does not map

### Changed

- Agents are sent to the operation map first. `.devmap/index.json` gains an `operations` section
  (counts, data models, notes on checks that are not followed, and the commands to ask with), and its
  `agentInstructions`, the block `devmap init` writes into `AGENTS.md` and `DEVMAP.md` name
  `devmap trace` and `devmap data`. `.devmap/features/*.json` is still written. `init` never rewrites
  an existing block or `DEVMAP.md`; `index.json` is regenerated on every `analyze`
- `snapshot.json` `agentInstructions.defaultMode` is `operation-map-first` when operations were found
- `devmap analyze` prints how many operations it mapped and how to ask about them, and the "Go
  deeper" section of `devmap onboarding` lists `trace` and `data`

### Fixed

- Remix flat routes behind an adapter and routes with escaped underscores are detected
- Express routers keep the prefix they are mounted under (`app.use("/api", router)`)

## [0.9.4] - 2026-11-12

### Added

- `project.detectedFrameworks` lists every framework a project shows signals for. A monorepo with a
  Next.js site, an Expo app and a TanStack Start app used to name only `nextjs`, because
  `project.frameworks` keeps one winner per category (it still does, and it still gates route
  detection). `devmap doctor`, `devmap analyze` and `.devmap/index.json` show the full list, and a
  framework a larger one already implies (the React inside Next.js) is not listed next to it. Older
  snapshots without the field fall back to `frameworks`
- `ownership` in the snapshot stores the deterministic ownership topology (`single_user_isolated`,
  `shared_access`, `direct_messaging`, `unclear`) next to the cross-user fields it was read from

### Changed

- Feature confidence tells a name from a package. A vocabulary signal that only a file name or a
  local import supports (a `cache.js`, a `session-storage.js`) is reported at `medium` at most, unless
  a route is served from its files; an imported vendor package keeps it `high`. A scoped package counts
  through its scope, so `@playwright/test` is Playwright while `@standard-schema/spec` is not "spec
  tests". SvelteKit's own runtime was reported with Authentication, Caching, CMS & Content, Background
  Jobs and Testing at `high`
- A file TypeScript had to recover from is reported at `medium` instead of `high`, and a template-only
  `.vue`, `.svelte` or `.astro` file already was
- The onboarding headline and summary lead with the features that describe the product, ordered by
  file count, and name supporting ones (analytics, caching, authentication) last. A Next.js app whose
  alphabetically first feature was Analytics read "Personal app with analytics as the core feature"
- "Personal app" in the onboarding tagline needs `single_user_isolated`; any other topology gets a
  neutral description

### Fixed

- A hung AI endpoint no longer blocks `explain`, `flow` or the MCP `devmap_explain` tool. Every chat
  request is aborted after `DEVMAP_AI_TIMEOUT_MS` (default 120 s) with a clear error, and
  `devmap analyze` still completes without AI
- A one-line bundle without `.min.` in its name no longer makes `devmap analyze` hang (a 1.7 MB file
  took over 120 s). A line over 50,000 characters is skipped and the file is listed with low confidence
- An AI-inferred domain that no entity, route or feature in the project supports is ignored with a
  warning. A mock endpoint answering "Hospital Patient Management System" for a blog starter had its
  domain, summary and an "Appointment Booking" feature accepted. A feature whose only related entities
  are generic (`User`, `Account`, `Session`) is dropped
- A Vue file with both `<script>` and `<script setup>` reads every block, so its imports reach the
  graph and the impact analysis (an article component went from 2 imports to 7)
- Tooling configs (`vitest.config.e2e.ts`, `*.config.mts`) are no longer entry points, and an Angular
  `app.config.ts` is one only next to its `app.component`, routes or module
- `next.config` and `nuxt.config` are read from source files only, so an `examples/with-nextjs` folder
  no longer makes a project Next.js (excalidraw was reported as `nextjs`)
- Images, fonts, media and PDFs are not feature evidence: `PayPal.svg` no longer produces a Payments
  feature
- `packages: ["."]` in a workspace list no longer makes a project a monorepo
- A `/docs` page and the Documentation role are one feature named "Documentation", not `Doc` and
  `Documentation`
- `devmap onboarding --write` no longer makes the snapshot stale, because `onboarding.md` in the project
  root is not part of the fingerprint. An unsupported `--language` is an error that names the
  supported ones instead of falling back to English
- The onboarding stack line no longer repeats a name ("Prisma" twice), and purposes no longer end in
  two periods or read "application application"

## [0.9.3] - 2026-11-09

### Added

- Drizzle ORM schemas are read as entities. `pgTable`, `mysqlTable`, `sqliteTable` (and the SingleStore,
  MSSQL and CockroachDB builders) give each table its columns, its foreign keys (`.references()`)
  and its `relations()`. A Drizzle project used to fall back to entities guessed from URL segments: a
  SvelteKit app with 15 tables was reported with 9 invented entities (`Reset`, `Chat`,
  `Conversation`, ...) and 0 relations, and now gets its 15 tables and 42 relations

### Fixed

- Resource names from plurals that end in "s" keep the "s" of the singular: `statuses` is `Status`,
  `aliases` is `Alias`, and `exercises` is `Exercise` instead of "Exercis Management". The capability
  detector and the entity extractors share one `singularize`, so a model and its endpoint get the
  same name and no longer show up as two features over the same files
- Read-only `stats`, `report(s)` and `analytics` endpoints belong to "Statistics & Reporting" and no
  longer produce "Stat Management" or "Report Management" CRUD features. A resource that accepts
  writes is still a managed resource
- Action segments such as `reset`, `toggle`, `sync`, `export`, `import`, `download`, `confirm`,
  `cancel`, `approve`, `reject` and `retry` are no longer reported as entities
- A `checkout` file no longer makes a "Payments" feature by itself. A point-of-sale checkout was
  reported as Payments with high confidence; a payment provider (`stripe`, `midtrans`, `xendit`, ...),
  `payment`, `billing` or `invoice` still does
- `project.language` names the language of a non-JS/TS project: `php`, `python`, `ruby`, `go`, `java`,
  `csharp` or `rust`, when its files outnumber the TypeScript and JavaScript ones. A Laravel app with
  a few Vue files was reported as `javascript`

## [0.9.2] - 2026-11-06

### Fixed

- NestJS routes read the `@Controller({ path })` object form and array paths (`@Controller(['a', 'b'])`,
  `@Post(['x', 'y'])`). The controller prefix used to be dropped, so
  `@Controller({ path: '/v2/clients/:clientId' })` with `@Get('/')` was reported as `/`
- Routes no longer come from specs, e2e suites or sample apps. `isArchitectureSource` now also treats
  a root-level or workspace-member `integration/` and `sample/` folder as non-production, so a repo
  like NestJS no longer reports 633 test-only routes (1 left) or `integration/*/app.module.ts` as
  entry points
- Onboarding calls a published package with no app, API or CLI in it a library ("fastify — a
  reusable library.") instead of "Personal app with caching as the core feature"

## [0.9.1] - 2026-11-05

### Changed

- A file over 5 MB is listed but not read. `warnings` names it and its size feeds the snapshot
  fingerprint, so a data dump in a project can no longer exhaust memory (six 400 MB files used to
  end the run with an out-of-memory error and no snapshot)
- The snapshot fingerprint includes the DevMap version. After upgrading, `devmap doctor` and the MCP
  tools report a snapshot written by an older release as stale, and `devmap analyze` regenerates it
  once instead of reusing it

### Fixed

- `devmap analyze` takes `.devmap/analyze.lock`, like the MCP server does, so a terminal analysis
  and an MCP refresh can no longer write the snapshot at the same time. A second analysis fails with
  "Another DevMap analysis is already running" instead of racing
- Analyzer hangs and crashes (found by running it on 12 real projects and 13 adversarial ones):
  - Symbol line numbers come from a precomputed line index. ts-morph's `getStartLineNumber()`
    recounted newlines from the top of the file on every call, so a generated file with tens of
    thousands of declarations took minutes (4 MB and 50k functions: over 170 s before, 2.7 s now)
  - `import ... from` and `export ... from` are read with a bounded pattern, so a file without
    quotes is no longer rescanned from every `export` (12k functions: 13 s before, 1.3 s now)
  - A 100k-character identifier no longer stalls the search-term index
  - A symlink that resolves outside the project is skipped instead of read
  - A malformed AI domain-inference answer, or a bad `.devmap/domain-cache.json`, is validated and
    dropped (no domain) instead of throwing on every run
- Snapshots no longer depend on the machine locale: text is ordered with a fixed collator instead
  of `localeCompare`, which gave 7 of 12 test projects a different snapshot under `cs_CZ` or `tr_TR`
- Analyzer claims without evidence:
  - The language is `unknown` when a project has no TS/JS files (a Django project was `typescript`)
  - A server framework listed only in `devDependencies` counts only when production code imports it
    (an HTTP client with a test server was reported as an Express `api-service`)
  - `.d.ts` files are no longer entry points (one ranked as the top critical file of an Express
    project), and `test-d/` folders are not production source
  - `workspaceType` comes from declared workspace members (`workspaces`, `packages:` in
    `pnpm-workspace.yaml`), not from a lone `pnpm-workspace.yaml` or a second `package.json`
  - Features from the vocabulary registry list only the search terms found in the project's own
    paths and imports (20 of 91 features across the test projects listed vendors the project does
    not use)
  - Two features with the same name get a folder hint (`Home (homes)`) and unique ids, so one of
    them is no longer dropped from `.devmap/features/`
  - A feature inferred by AI must name entities the project actually has

## [0.9.0] - 2026-10-30

### Added

- `devmap mcp`: run DevMap as an MCP server over stdio so AI agents can query the project map
  with tool calls (`--root`, `--auto-refresh`, `--allow-ai`)
  - Tools: `devmap_overview`, `devmap_map`, `devmap_flow`, `devmap_routes`, `devmap_impact`
    (direct and transitive dependents, affected features, critical dependents), `devmap_find`,
    `devmap_analyze` and, only with `--allow-ai`, `devmap_explain`
  - Resources `devmap://snapshot`, `devmap://devmap-md`, `devmap://feature/{id}` and prompts
    `devmap_onboard`, `devmap_plan_change`
  - Read-only and static by default: no AI provider is contacted unless `--allow-ai` is set;
    every result reports whether the snapshot is stale; results are size-capped and say when
    they are truncated
  - `devmap_analyze` refreshes the snapshot (single analysis shared by concurrent calls,
    progress notifications, `running` status past the timeout, `aiDataDropped` when a static
    rebuild loses AI-derived data); `--auto-refresh` does it before answering and falls back to
    the older snapshot when it fails
  - `.devmap/analyze.lock` prevents two MCP servers from writing the snapshot at once
- `mcpName` in `package.json` for the MCP Registry
- `docs/mcp.md` and a landing-site docs page for the MCP server

### Changed

- `runMap`, `runFlow`, `runAnalyze` and `runExplain` are exported; `map` and `flow` accept `write`
  and `loaded`, `flow` accepts `narrate`, and `analyze` accepts `offline`. CLI behavior is unchanged
- The CI and publish workflows run `test/mcp-smoke.mjs` against the build before publishing
- Website: MCP section on the landing page and an MCP section in the docs

## [0.8.4] - 2026-10-29

### Changed

- Website: landing and docs redesign, npm-style copy box and a command explorer

### Fixed

- Route and feature detection (found by running the analyzer on real Fastify, SvelteKit and
  Express projects):
  - `@fastify/autoload` is read: the folder path under the autoloaded `dir` prefixes every
    route (`routes/api/tasks/index.ts` serves `/api/tasks`), plus the registration `prefix`,
    `routeParams` and `dirNameRoutePrefix: false`. Before, every route was relative to `/`
    and the resource was lost
  - A `:id` or `{id}` URL parameter is never a resource, so `/:id` no longer becomes a
    ":id Management" feature (a shared `isDynamicSegment` replaces three different checks)
  - In SvelteKit, Astro and Nuxt an `@` folder is a literal URL character (`/profile/@[user]`);
    only Next's App Router treats `@slot` as a parallel route
  - A snake_case table (`user_roles`) is the entity `UserRole`, not "User_role"
  - A one-letter URL segment (`app/s/[subdomain]`) no longer crashes the whole analysis
    (`singularize("s")` returned an empty string)
  - A wildcard (`/api/*`) is never a resource, so it no longer becomes a feature named `*`

## [0.8.3] - 2026-10-25

### Added

- A "VS Code Extension" feature for files that use the `vscode` API

### Fixed

- Feature detection (found by running 0.8.2 on a snippet manager with a web app and an
  editor extension): behavioral capabilities such as Content Sharing, Social Interactions
  and Public Discovery no longer fuse a resource, its collections and every behavior into
  one feature named after a page ("Share" held Snippet and Collection)
- A CRUD capability (`Snippet Management`) keeps its resource: it can no longer be pulled
  into another resource's feature through a shared route, so Snippet and Collection stay
  separate with their own entry points
- In an API with 10 or more routes, a single read-only endpoint (`GET /api/sidebar`,
  `/api/user-stats`) is no longer a one-file "Management" feature; a small API keeps it
- Resources named with a dash or underscore are named like models (`user-stats` is
  `UserStat`, not "User-stat")

## [0.8.2] - 2026-10-25

### Fixed

- Feature detection (found by running 0.8.1 on a real chat app): vocabulary signals such as
  Rate Limiting, Background Jobs, Encryption and Caching no longer fuse with each other or
  with a Reminder feature just because they share a file, so each stays visible
- A page and an entity or capability that only share a component are separate features;
  they still merge through the same route resource, entity or name (`Payments` and
  `Payment Management` are the same name)
- A feature's entry point is the page closest to the root, never a file under `scripts/`,
  `tools/` or `bin/`
- Scoped package terms (`@sentry/nextjs`, `@trigger.dev`) now match imports of that package
- `node:crypto` alone no longer means Encryption (it is also used for hashing), and a single
  file importing `redis` is no longer Caching

## [0.8.1] - 2026-10-25

### Added

- A "Home" feature for the page served at `/`, kept separate so it does not absorb the
  features it links to; the landing-UI role feature is folded into it

### Changed

- Website SEO: canonical URLs, Open Graph and Twitter cards with a 1200x630 preview
  image, JSON-LD (`WebSite`, `SoftwareApplication`, `TechArticle`, breadcrumbs),
  `robots.txt` and `sitemap.xml`, and a descriptive title and description for the docs page
- npm package page: richer description and keywords, `homepage` points to the website,
  and the README opens with badges, a tagline and links to the docs (shown on npm from the
  next publish)

### Fixed

- Feature detection no longer reports features from generic words: `index` no longer
  means Search, `event` Analytics, `content`/`mdx` CMS, `push` Notifications, and a
  service worker is not Background Jobs. `blob` only counts as a package import.
- Tool-generated folders (`.adonisjs/`, `.github/`, ...) and `e2e/` / `cypress/` folders
  no longer create features or become entry points
- `robots.txt`, `sitemap.xml`, `healthcheck`, `revalidate`, `trpc` and auth verbs such as
  `login` no longer produce "<name> Management" features
- Pages are named like pages: `settings` stays "Settings", `scheduled-posts` becomes
  "Scheduled Post", `status` is no longer "Statu"
- A component reachable from several pages is no longer claimed by the first page
- Two different pages are never merged through a shared component, and a signal such as
  Authentication no longer fuses the login, join and notes pages into one feature named
  after whichever sorts first (this hid "Notes" in the Remix Indie Stack)
- "CLI Commands" requires a real command-line program (shebang, `process.argv` or a CLI
  library) instead of any `src/main.ts`, `src/index.ts` or `commands/` folder

## [0.8.0] - 2026-10-23

### Added

- Framework detection and route mapping for Angular (`Routes` arrays, `loadComponent`,
  `children`, lazy `loadChildren` into routes files and NgModules), SolidStart,
  Qwik City, Elysia (`prefix`, `group`, `guard`, `.use` plugins across files), Koa
  (`@koa/router` / `koa-router` / `koa-route`, nested routers, `koa-mount`) and
  AdonisJS (v4–v6 route files, groups, `resource()`)
- Route paths and prefixes held in constants, `as const` objects, enums and template
  strings are resolved across files by the new Angular, Elysia, Koa and Adonis detectors
- Client-side router detection: React Router `<Routes>`/`<Route>` JSX and
  `createBrowserRouter` object trees, Vue Router route arrays, TanStack Router
  code-based routes (`getParentRoute`) and `svelte-spa-router` maps, including
  route tables kept in their own file and lazy `import()` pages
- Hono apps built by factory functions (`() => new Hono()`,
  `createFactory().createApp()`) and helpers that register routes on an app
  they are given
- Next.js routes: private `_folders`, intercepting routes, `@slot` pages and
  the `sitemap`/`robots`/`manifest` metadata routes are normalized

### Changed

- Critical-file ranking no longer keys on devmap's own file names. Files named
  router, controller, orchestrator, engine, dispatcher, scheduler, pipeline,
  registry or kernel, and non-index files that import eight or more local
  modules, get the execution-responsibility bonus

## [0.7.0] - 2026-10-22

### Added

- Framework detection and route mapping for Remix (v2 flat routes, folder
  routes, `remix-flat-routes`), React Router v7 framework mode (`app/routes.ts`
  with `route`, `index`, `layout`, `prefix` and `flatRoutes`), TanStack Router
  and TanStack Start (file routes, Start server handlers as API routes), Expo
  Router (`app/` and `src/app/`, groups, dynamic segments, `+api` routes) and
  Hono (`new Hono()` chains, `basePath`, `route()` mounts across files, `on`,
  `@hono/zod-openapi`)
- These route detectors find their own projects, so a monorepo now lists the
  routes of each frontend (Next + Expo + TanStack Start, say) instead of only
  the framework that won the single frontend slot
- Aliases declared only in bundler config are read without running it:
  `resolve.alias` in Vite, Vitest, webpack, Rollup and Astro (under `vite`),
  `kit.alias` in svelte.config, `alias` in nuxt.config and
  `config.resolve.alias[...] =` in a next.config webpack hook; object and
  `[{ find, replacement }]` forms, `path.resolve(__dirname, ...)`,
  `fileURLToPath(new URL(...))`, template strings and constants
- Entry points: React Router `app/routes.ts` and route modules, Remix route
  modules, TanStack `__root`/`router`, Expo `_layout`

### Changed

- Generated files (`routeTree.gen.ts`, `*.generated.ts`) no longer count as
  importers, so the files they index still show up as entry points, and they are
  never entries themselves

### Fixed

- A Remix folder route (`app/routes/blog/route.tsx`) is no longer mistaken for a
  Next.js App Router route handler

## [0.6.0] - 2026-10-20

### Added

- JS/TS monorepos: imports of workspace packages by name (`@acme/ui`,
  `@acme/ui/button`) now become dependency edges, resolved through the
  package's `exports` (conditions and `*` patterns), `source`/`module`/`main`
  and file layout; built output (`dist/`, `lib/`) is mapped back to `src/`
- package.json `imports` (`#internal/*`) subpath imports resolve inside the
  nearest package; bundler query suffixes (`./x.ts?raw`) are ignored
- Nuxt: `~`, `@`, `~~`, `@@`, `#shared`, `#server` aliases (Nuxt 3 root layout,
  Nuxt 4 `app/`, custom `srcDir`) and auto-import edges for components,
  composables, utils, `shared/`, `server/utils/` and Pinia stores
- Entry points are read from package.json (`bin`, published `main`, script
  targets) and framework conventions (Nuxt `app.vue`/`pages`/`server/api`,
  SvelteKit `+page`/`+server`, Remix `root`/`entry.*`, Next Pages Router)
- CommonJS exports (`module.exports = { ... }`, `exports.x = ...`) are read as
  exports and symbols
- Database detection recognizes TypeORM, Sequelize, MikroORM, Kysely, Knex,
  Firebase, Convex, PocketBase, MongoDB, Neon/Vercel Postgres, libSQL and
  Redis, and reports secondary stores as `database.additional`

### Fixed

- A `models/` or `schemas/` folder no longer makes a project "Mongoose";
  those folders only count once `mongoose` is installed
- tsconfig/jsconfig files in root-level folders such as `frontend/` are found,
  not only the ones under `apps/` and `packages/`
- On real projects this cuts "isolated" source files from 43% to 14%
  (create-t3-turbo) and from 87% to 8% (Nuxt app), so critical files and
  change impact are no longer computed from a near-empty graph

## [0.5.0] - 2026-10-17

### Fixed

- `scanFiles` no longer deadlocks (exit code 13, no output) on projects with
  50 or more directories open at once, and skips dangling symlinks and
  unreadable subdirectories instead of aborting the scan
- CRUD resources (`orders`, `users`, ...) are no longer merged into a single
  feature: capabilities are deduplicated by kind and name, and the feature
  merger refuses to union distinct entities
- Import graph: tsconfig/jsconfig aliases now work with comments and trailing
  commas, `extends`, `baseUrl`, project `references`, workspace sub-packages
  and SvelteKit `$lib`; exact aliases no longer capture longer specifiers
- Import graph: duplicate and self edges removed, dynamic `import()`,
  `import x = require()` and `import("x")` types create edges, `.jsx`/`.mts`/
  `.cts` specifiers resolve, and `../x` above the project root no longer
  matches root files
- Nested `.gitignore` files are honoured, binary extensions match
  case-insensitively, `.env` matching is by file name (`.envrc` is kept), and
  the ignore cache is reset on every scan
- `package.json` with a UTF-8 BOM is parsed; `@vue/cli-service` marks a Vue
  app; npm's default `"main"` no longer turns an Express/Next app into a
  library with an unknown framework
- Entry points no longer list barrel `index.ts` files that the app imports;
  only production code counts as an importer
- `src/features/demo` and `src/docs` are analysed as source; sample and docs
  folders are only excluded at repo or workspace level
- Routes: `pages/index` is `/`, `export { handler as GET }` and
  `export const { GET } = handlers` report methods, Nuxt `server/api` and
  `server/routes`, Express mounts with middleware, and multi-level routers
- File scope: root `test/` folders are tests, `.svelte`/`.vue`/`.astro` and
  SvelteKit `+page`/`+layout` files are UI, not API
- Project fingerprint no longer depends on the machine locale

### Added

- Import and symbol extraction for Python, Ruby, PHP, Go, C# and Java
  (previously always empty, with bogus symbols from docstrings), plus graph
  edges for Python imports, Ruby `require_relative` and relative PHP
  `require`/`include`

### Changed

- Dependencies updated within their semver ranges (`ignore`, `p-limit`,
  `tsx`, `@types/node`, and web tooling)

## [0.4.1] - 2026-10-03

### Added

- Analyzer pipeline loading spinners in `createProjectMap`: scanning,
  analyzing, dependency mapping, entity/feature extraction, and optional
  AI domain inference, with TTY animation, non-TTY fallback, and silent
  JSON output

### Changed

- Welcome banner trimmed to the big wordmark plus separator; removed the
  `[ DEVMAP CLI ]` label and capabilities line
- `devmap analyze` drops the duplicate scanning line now covered by the
  pipeline spinner

## [0.4.0] - 2026-09-13

### Added

- tRPC router and procedure detection
- Encryption/crypto signal descriptor in the feature registry
- Feature reconciliation diagnostics in project map and devmap doctor

### Changed

- Authentication semantic-role detection participates in the same
  feature candidate/reconciliation pipeline as every other detector

## [0.3.5] - 2026-09-13

### Fixed

- Entity feature detection no longer lets infrastructure or true-child
  entities starve out real domain entities when a Prisma schema has more
  than 8 relation-bearing models
- Page-feature ownership no longer inflates through barrel/re-export files,
  preventing unrelated components from being attributed to the wrong page
- Feature reconciliation no longer treats high fan-in shared files as
  sufficient evidence to merge unrelated feature candidates

## [0.3.0] - 2026-08-26

### Added

- Custom OpenAI-compatible provider support: `devmap init` now offers any
  self-hosted or third-party OpenAI-compatible endpoint with a base URL prompt
  (default `http://localhost:20128/v1`) and a model list fetched from the
  endpoint's `/models`
- Data-driven provider registry centralizing per-provider behavior and
  metadata, replacing hardcoded Groq/OpenRouter branching across config, init,
  config, doctor, and client creation
- Automated npm release: tag-pushed `v*.*.*` tags build, test, and publish via
  npm OIDC trusted publishing (`.github/workflows/publish.yml`)

### Changed

- Package description and README copy reframe DevMap as a persistent, reusable
  context layer for humans and AI agents
- Groq and OpenRouter clients share one SSE streaming/parsing helper with
  identical external behavior; custom endpoints get distinct connection-error
  wording
- Non-interactive init on providers without automatic model selection now
  fails clearly instead of saving an unusable `model: "auto"`

## [0.2.0] - 2026-08-18

### Added

- OpenRouter provider support with interactive provider selection, API-key
  validation, streaming responses, and user-selected free or paid models
- `ts-morph` analysis for JavaScript and TypeScript behind a normalized
  analyzer registry with heuristic and fallback analyzers
- Lightweight `.devmap/index.json` and per-feature navigation maps for agents
- `devmap map` for full dependency-graph navigation
- `devmap flow` with curated and AI-narrated flow documents
- `devmap explain` for file, feature, and function explanations

### Removed

- `devmap ask` (replaced by `devmap explain` and `devmap flow`)

### Changed

- Root-manifest CLI/library detection no longer blanks out a correctly
  detected workspace framework in mixed monorepos, and the minimum supported
  Node.js version is stated precisely as 22.12 to match dependency engines
- Snapshot metadata now separates the primary framework from frameworks found
  in workspace packages, prioritizes root documentation, and emits semantic
  file purposes and provider-neutral AI flows
- Project classification now supports multiple simultaneous project types —
  a workspace can be both a `node-cli` and a `web-app` at once — and demo,
  example, and sample projects are excluded from analysis
- Feature and service detection vocabulary is centralized in a domain registry
  (`analyzers/registry/`) so DevMap no longer detects itself as using the
  services it merely documents
- `devmap init` defaults OpenRouter to `openrouter/free` on Enter and explains
  how to change the stored model with `devmap config model <model-id>`
- Feature detection now separates documentation, landing UI, CLI commands,
  analysis, snapshot, and AI roles before assigning technical features
- Generated agent guidance now uses index-first navigation and treats the full
  snapshot as a last-resort archive

## [0.1.0] - 2026-06-15

Initial early beta release.

### Added

- `devmap init` with Groq key validation and safe project setup
- Static analysis for Next.js and Express projects
- Versioned reusable snapshots with stale and corrupt-state detection
- Route, dependency, entry point, database, feature, and service detection
- `devmap analyze` with cached AI architecture interpretation
- Command-based Groq model routing and configurable model overrides
- Streaming human-readable AI responses
- Machine-readable `--json` output for all MVP commands
- `devmap doctor` diagnostics
- Safe `DEVMAP.md` and `AGENTS.md` integration
- Cross-platform CI for Windows, macOS, and Linux on Node.js 22 and 24
- Packed-package end-to-end tests for Next.js and Express fixtures

### Security And Privacy

- Local persisted configuration and snapshots are validated before use
- Context file reads reject traversal and symlink escape outside project root
- Secret files and generated directories are excluded from scanning
- Raw stack traces and API keys are not printed during normal failures

### Known Limitations

- Supported stacks are limited to Next.js and Express
- Groq is the only AI provider
- Token-efficiency benchmarks are not yet published
- External user feedback will be collected after the beta is published

[Unreleased]: https://github.com/itsflaid/devmap/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/itsflaid/devmap/releases/tag/v0.12.0
[0.11.1]: https://github.com/itsflaid/devmap/releases/tag/v0.11.1
[0.11.0]: https://github.com/itsflaid/devmap/releases/tag/v0.11.0
[0.10.0]: https://github.com/itsflaid/devmap/releases/tag/v0.10.0
[0.9.4]: https://github.com/itsflaid/devmap/releases/tag/v0.9.4
[0.9.3]: https://github.com/itsflaid/devmap/releases/tag/v0.9.3
[0.9.2]: https://github.com/itsflaid/devmap/releases/tag/v0.9.2
[0.9.1]: https://github.com/itsflaid/devmap/releases/tag/v0.9.1
[0.9.0]: https://github.com/itsflaid/devmap/releases/tag/v0.9.0
[0.8.4]: https://github.com/itsflaid/devmap/releases/tag/v0.8.4
[0.8.3]: https://github.com/itsflaid/devmap/releases/tag/v0.8.3
[0.8.2]: https://github.com/itsflaid/devmap/releases/tag/v0.8.2
[0.8.1]: https://github.com/itsflaid/devmap/releases/tag/v0.8.1
[0.8.0]: https://github.com/itsflaid/devmap/releases/tag/v0.8.0
[0.7.0]: https://github.com/itsflaid/devmap/releases/tag/v0.7.0
[0.6.0]: https://github.com/itsflaid/devmap/releases/tag/v0.6.0
[0.5.0]: https://github.com/itsflaid/devmap/releases/tag/v0.5.0
[0.4.1]: https://github.com/itsflaid/devmap/releases/tag/v0.4.1
[0.4.0]: https://github.com/itsflaid/devmap/releases/tag/v0.4.0
[0.3.0]: https://github.com/itsflaid/devmap/releases/tag/v0.3.0
[0.2.0]: https://github.com/itsflaid/devmap/releases/tag/v0.2.0
[0.1.0]: https://github.com/itsflaid/devmap/releases/tag/v0.1.0
