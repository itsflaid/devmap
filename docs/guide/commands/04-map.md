# `devmap map`

**Source:** `packages/cli/src/commands/map.ts`

`devmap map` has **different rendering functions** depending on what kind of
target was given. The file one is built on ch. 9's
`buildBoundedTree`/`buildReverseGraph`; the project and area ones
(`commands/mapAreas.ts`) read the operation map (ch. 16) and make no graph walk.
Before 0.11 there was a fourth, feature mode; it went away with features.

## Area views

With no target and a snapshot that has areas, `buildAreaOverview()` prints a table
of areas (operations, written models, operations with no check found), the most
written models, entry points, the checks that are not followed, and an
area-to-model Mermaid diagram. `buildAreaMap()` prints the lines of
`.devmap/areas/<area>.md` (`renderArea()`), the files most of the area's
operations went through, and an operation-to-model diagram. `--all`, or a
snapshot without areas, prints the project map instead: entry points, critical
files and the largest folders (`buildProjectMap()`), or the full file dump under
`--all`. A file map adds the operations whose `files` list names the file.

## Target resolution decides everything downstream

```ts
function resolveMapTarget(snapshot, target): ResolvedTarget {
  if (!target) return { mode: "project", value: "project" };
  const area = findArea(snapshot, target);          // commands/mapAreas.ts
  if (area) return { mode: "area", value: area.name };
  const fileTarget = resolveFileTarget(snapshot, target);
  if (fileTarget) return fileTarget;
  throw new DevmapError(`"${target}" isn't a known area or file.`, /* lists the areas */);
}
```

No target → project mode. A case-insensitive match against an area name, with
`/` written as `-` or a singular spelling accepted when only one area fits → area
mode. Otherwise, `resolveFileTarget()` (`utils/targetResolver.ts`) tries to resolve
it as a file — supporting partial/fuzzy path matches, not just an exact
`fileIndex` key. Only if none of these resolve does it throw, and the error
message lists the known areas so the person isn't left guessing.

## File mode: two trees, deliberately asymmetric depth

```ts
const USES_DEPTH = 2;
const USED_BY_DEPTH = 1;
```

`buildFileMap()` walks the **forward** graph (`snapshot.fileGraph`) for
"Uses" at depth 2, and the **reverse** graph (`buildReverseGraph`, ch. 9)
for "Used by" at depth 1 — not the same depth for both. A file's outgoing
dependencies are usually a bounded, meaningful chain worth showing two
levels deep; incoming references ("who imports me") can fan out sharply
for a shared utility, so it's kept shallower by default even before ch.
9's `maxChildren` cap kicks in. `--depth` overrides both trees to the same
value if you need more of either.

## Project mode without areas

A snapshot with no operations (or `--all`) has no areas to show. `buildProjectMap()`
lists the entry points, the critical files and the largest folders. `--all` calls
`buildFullProjectDump()` instead: every file in `fileGraph`, sorted, each with its
complete dependency list, no capping — the one path in the command that reads
`fileGraph` completely raw.

## Output: always written to disk, regardless of `--json`

Unlike `devmap onboarding`'s opt-in `--write`, `devmap map` **always**
writes both a `.md` and a `.mermaid` file to `.devmap/maps/<slug>.md`/
`.mermaid` (`slugifyMapName()` turns an area name or file path into a
filesystem-safe slug) — this happens before the command even decides
whether to print to the terminal or emit JSON. The `--json` response
still includes both the markdown and mermaid content inline (`built.markdown`,
`built.mermaid`) *in addition to* the paths they were written to, so a
JSON-mode caller doesn't have to read the files back off disk to get the
content.

## See also

- Ch. 9 for `buildBoundedTree`, `buildReverseGraph`, `DEFAULT_MAX_CHILDREN`,
  and `renderMermaid`/`renderTree` (`utils/mapRenderer.ts`)
- Ch. 16 for the areas that the project and area views read
- Ch. 14 for `isSnapshotStale`, checked here the same way `onboarding.ts`
  checks it
