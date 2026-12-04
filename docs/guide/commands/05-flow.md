# `devmap flow`

**Source:** `packages/cli/src/commands/flow.ts`

`flow` is the older name of `trace --diagram`, kept so existing scripts and
agent prompts keep working. The whole file is one function:

```ts
export async function flowCommand(target, options = {}) {
  await traceCommand(target, { ...options, diagram: true });
}
```

So `devmap flow "POST /api/todos"` and `devmap trace "POST /api/todos" --diagram`
print the same card as a Mermaid sequence diagram (`operations/diagram.ts`). See
[`10-trace-data.md`](./10-trace-data.md) for target resolution, `--json` and the
diagram rules.

## What was removed

Before 0.11 `flow` listed curated feature flows (`snapshot.flows`), took a
feature or route, and could ask the AI provider to narrate each flow. Features,
`snapshot.flows`, `generateMinimalFlows` and the narration prompt are gone, and
the `flowNarration` AI task with them. Without a target, `flow` now lists the
operations like `trace` does.

## See also

- Ch. 16 for the operation cards that the diagram draws
