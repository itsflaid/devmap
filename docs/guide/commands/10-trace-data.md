# `devmap trace` and `devmap data`

**Source:** `packages/cli/src/commands/trace.ts`. For usage, see
[`docs/commands.md`](../../commands.md#devmap-trace).

Both commands are lookups over the operation map stored in the snapshot (ch. 16).
They analyze nothing and write nothing.

## One core, two front-ends

`runTrace()` and `runData()` return a structured result that includes `text`, the
compact form from `format.ts`. The CLI prints the text, `--json` drops it and
prints the structure, and the MCP tools `devmap_trace` and `devmap_data` return the
text with a staleness footer. Text is what an agent receives because one fact per
line costs less context than the same facts as nested JSON.

A caller that already holds a snapshot passes it as `loaded`, so the MCP server
does not read and re-scan on each query.

## Resolving a target

`findOperations()` tries tiers and stops at the first that matches: id, path,
declaring file, text inside id or path, calling file. Paths are normalized so
`:id`, `[id]` and `{id}` are equal. When nothing matches, the error names the
operations that share the most words with the target.

`resolveModel()` ignores case and a plural `s`. Names of declared entities come
from `declaredModels()`; entities guessed from route names are not models.

## Limits on output

A target shows 5 cards and lists the ids of the rest; a bare `trace` lists 150
ids; `data` shows 40 uses per list. Inside a card, long lists end in `+N more`.
`--limit` raises the outer limits.

## Errors

A snapshot without `operations` (made by an older version) raises a `DevmapError`
asking for `devmap analyze --fresh`. A stale snapshot is not an error: the result
carries `snapshot.stale` and the terminal prints a warning.

## `--diagram` and `flow`

`devmap trace <target> --diagram` (MCP: `diagram: true`) adds one Mermaid sequence
diagram per card, built by `buildTraceDiagram()` in `analyzers/operations/diagram.ts`.
The order is only drawn where the code gives it: checks, calls and data access written
in the operation's own file are sorted by line. What happens in other files comes after
a note that says the order is not known, and branches are not drawn, so a check inside
an `if` looks like any other. `devmap flow "<route, procedure or action>"` runs the same
thing; any other `flow` target keeps the older behavior.
