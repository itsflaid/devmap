# 16. Operation Map

**Source:** `packages/cli/src/analyzers/operations/`

The operation map answers the question: what happens when one thing is triggered.
It produces one card per endpoint, tRPC procedure, page, server action, CLI
command and exported function, stored in the snapshot as `operations`. Since 0.11
it is the only map: features were removed.
`devmap trace` and `devmap data` read it ([command notes](./commands/10-trace-data.md)).

The pipeline calls `buildOperationMap()` after the capability step (ch. 1). It takes
the scanned files, the detected routes, the dependency graph and its import
resolver, the Prisma model names and the package entry files.

## Layout

| File | Role |
| --- | --- |
| `index.ts` | `buildOperationMap()`: drafts, cards, ids, shared helpers |
| `sourceProgram.ts` | In-memory TypeScript program over the scanned files |
| `resolve.ts` | From a name or expression to the function bodies it can run |
| `handlers.ts` | Wrappers, middleware and re-exports around a handler |
| `endpoints.ts`, `procedures.ts`, `pages.ts`, `serverActions.ts` | Find the code behind each kind of operation |
| `facts.ts` | Walks a handler: data access, errors, checks, calls |
| `dataAccess.ts`, `filterKeys.ts` | Recognize queries and read their filter keys |
| `errorCodes.ts` | The status or code a node answers with |
| `clientCalls.ts`, `callers.ts`, `directives.ts` | Who calls an operation, and from which pages |
| `fallback.ts` | Commands (commander chains) and exported functions, used only when nothing answers requests |
| `areas.ts` | Which group each operation belongs to |
| `ui.ts` | Component tree and modules of each page; the file card of `trace` |
| `diagram.ts` | `trace --diagram`: a card as a Mermaid sequence diagram |
| `query.ts`, `format.ts` | Lookups and the text of a card |
| `types.ts` | `OperationMap`, `Operation`, `DataAccess`, `Guard` |

## One rule: silence over a wrong claim

A card is read by someone about to change code. A missing fact costs a look at the
source; an invented one costs a bug. So every fact carries a file, and what was not
followed is written down: `gaps` on a card, `notes` for the project. `no check
found` is a statement about the reading, not about the route.

## A real type checker, without the file system

`createSourceProgram()` builds a `ts.Program` from the scanned file contents. The
compiler host reads nothing from disk, packages stay unresolved, and local imports
go through the same resolver as the dependency graph, so aliases and workspace
packages behave identically in both. `.vue`, `.svelte` and `.astro` files go
through the analyzer's preprocessors first, and `lineOf()` adds the script's line
offset back.

Only `isArchitectureSource` files are parsed. Tests and samples never answer
requests, and leaving them out roughly halves the parse on some projects.

## Finding the handler

`resolveEndpoint()` tries, in order: a route that names its controller method
(AdonisJS, from the detector's `action` and `middleware`), an exported method
(`GET`, a Remix `loader`), a NestJS controller method whose decorators compose to
the path, a registration such as `router.get(path, auth, handler)`, and a default
export of a file route.

Registrations are matched by path suffix, because the file that registers a handler
does not see the prefix its router is mounted under. Along the way it collects
what runs before the handler: middleware of the same router or chain, guards
mounted on a covering path, and route hooks.

`peel()` separates `withAuth(withLimit(handler))` into the handler and its
wrappers. A wrapper's body is walked too, and what it finds is reported under the
wrapper's name.

## Walking a handler

`createFactCollector()` reads each function body once into an ordered list of steps
(error, data access, session read, branch, call) and reuses it for every operation
that reaches it. Calls are followed 6 deep.

A direct callee becomes a **check** when it reads the session, or when it can
answer 401 or 403 and also decides something. A helper that only builds an error
response decides nothing, so it is not listed as a check. An auth code raised by the
handler itself appears as `check in handler`.

`foldSharedHelpers()` moves the data access of a helper used by at least 5
operations and 40% of them into `shared`, so a session lookup is not repeated in
every card.

## Callers and screens

`findClientCalls()` collects fetch-like calls, HTTP client methods, tRPC hooks and
`/api/` strings. `matchRoute()` compares path segments and prefers the route with
the most literal segments; a match made only of parameters is ignored.

`screens` walks the import graph from the calling files up to pages. A plain file
graph is too coarse for this, which showed up on large monorepos:

- `declaringImports()` points a named import at the file that declares the name, so
  one export of a barrel does not pull in all of them. Type-only imports link
  nothing.
- A page counts only when the call is in its own file or the chain passes through
  browser code.
- The walk stops at `"use server"` and `server-only` modules.
- Path comparisons, type keys and module-level redirect URLs are not calls.

It is still import-based. A shared provider can widen the list.

## Pages and components

`buildUiGraph()` stores `operations.ui`: the files each page starts from (its own and
the SvelteKit or Next layouts above it) and the imports they reach. It reuses the
barrel-resolved graph of caller linking, so one export of `components/index.ts` does
not pull in the others. Snapshots without pages, and older ones, have no `ui`.

## Files and lines

`files` lists every file whose code was walked for the operation, its own file
included. It follows calls, not imports, so a file that only supplies a constant or
a type is not in it.

A check or call has a `line` when it is written in the operation's own file. A
wrapper, router middleware, a layout or a guard decorator is not, so it has none:
those run before the handler or in an order this reading does not know. For `check
in handler` the line is the first refusal.

## Commands and exports

A CLI and a library have no requests, so `fallback.ts` reads what they do offer. It
runs only when the map has no endpoint, procedure, page or action.

- **Commands** come from commander chains: `.command("x").action(handler)`,
  `new Command("x")` and `.name("x")`. A subcommand is named after its parent
  (`config model`). A name or parent that is not a literal or constant is skipped,
  not guessed.
- **Exports** come from the `main` entries of `package.json`, followed through
  re-exports. More than 200 is a dump of a barrel file, not an API, so none are
  listed and `OperationMap.limits` says so.

`answersRequests` and `lacksCheck` keep "no check found" off these cards: a command
is not public because it has no guard. Commands and exports are area `commands` and
`exports`, or `other` when alone.

## Areas

`assignAreas()` groups operations by words the code already has: the fixed segments
of a path, the names of a tRPC router, or the folders around a server action
(`docs/generated-files.md` lists the rules). Nothing is inferred from file names or
keywords, and AI is not involved, so the worst case is a plain name such as `other`
or `actions`, not a wrong claim about what code belongs together.

A site with at least two pages and at most 12 groups, none holding two operations,
keeps one area per group instead of putting everything in `other`.

`mergeKey()` cuts plurals and separators to compare words, and `commonest()` picks a
spelling that occurs in the code, so the cut form is never shown.

`cache/areaFiles.ts` writes one file per area. Writes made by a shared helper are
listed in the header, because the lines leave them out.

## Failure

A handler the checker cannot walk is marked `analysis failed for this handler` and
the rest of the map continues. If building the whole map throws, the pipeline adds a
warning and the analysis succeeds without `operations`.

## Testing

`test/operation-areas.test.ts` covers the grouping rules and the area files.
`test/operations.test.ts` builds small projects per framework and asserts guards,
filter keys, errors, callers and screens, that the same project gives the same map,
and what `trace`, `data` and `index.json` return. Fixtures miss what real
repositories do, so changes to caller linking are also compared on large public
projects.

## See also

- Ch. 3 for the route detectors that feed this map
- Ch. 9 for the dependency graph and import resolver
- Ch. 13 for how `index.json` points agents here
