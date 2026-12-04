# Index — what's in every file

`README.md` is the front door (philosophy, reading order, quick links).
This file is the lookup table: one short paragraph per `.md` file in this
folder, so you can find the right chapter without opening five of them first.
Chapters 6, 8 and 10 described feature detection and were removed in 0.11.

---

## System chapters (`guide/`)

### `01-pipeline-orchestration.md`
`analyzers/pipeline/projectMap.ts`: `createProjectMap()`, the function every
command ultimately calls. Why `callAI` is optional, the full call sequence from
`scanFiles` to the snapshot, the MD5 fingerprint, and the **two separate scoring
systems** (`rankCriticalFiles` vs. `calculateImportance`).

### `02-scanning-and-analysis.md`
`fileScanner.ts`, `filterEngine.ts` and the `AnalyzerRegistry` cascade. Deterministic
scan order, the four-layer ignore system, and the `TsMorphAnalyzer` →
`HeuristicAnalyzer` → `FallbackAnalyzer` fallback, including the `.vue`/`.svelte`/
`.astro` preprocessors.

### `03-framework-and-route-detection.md`
Dependency-first framework detection, per-framework route extraction, and the
database and service detectors.

### `04-entity-extraction.md`
The extractor strategy (Prisma → SQL → route fallback) behind `EntityInfo` and the
entity relation graph.

### `05-signal-registry.md`
The `SignalDescriptor` list behind external-service and AI-provider detection, and
how to add a provider.

### `07-capability-detection.md`
Behavioral signals from route shape, and why the thresholds are tuned
conservatively.

### `09-dependency-graph-and-flows.md`
`analyzers/graph/`: the file import graph, entry points, bounded tree walks, the
onboarding path and `changeImpact` (operation ids per file). The file name keeps
"flows" so links keep working; flow generation itself was removed in 0.11.

### `11-ai-domain-inference.md`
The domain-inference prompt, the SHA-256 cache, the ownership-topology heuristics
and `groundDomain()`, which drops an answer the project does not support.

### `12-ai-providers.md`
The Groq, OpenRouter and custom clients: retry, fallback and streaming; the
analyze prompt; snapshot enrichment of file purposes.

### `13-agent-navigation-output.md`
How `.devmap/index.json` and `.devmap/areas/*.md` are built, and the
`selectIndexCriticalFiles` ranking.

### `14-snapshot-cache-and-config.md`
Snapshot persistence and versioning (schema `"2"`), MD5 vs. SHA-256, and global vs.
project-local config.

### `15-onboarding-system.md`
The bilingual (EN/ID) `OnboardingModel`: tagline, areas, trace-first operations,
map limits and the start-here ranking.

### `16-operation-map.md`
`analyzers/operations/`: one card per endpoint, procedure, page, server action,
command and exported function. Finding the handler, walking calls, callers and
screens, areas, and the failure rules.

---

## Command chapters (`guide/commands/`)

- `01-init.md` — `commands/init.ts`: dependency injection, provider and key
  resolution, the AGENTS.md block and its replace-after-confirmation rule.
- `02-analyze.md` — `commands/analyze.ts`: the phases, the fingerprint fast path,
  the analysis lock, AI at the end.
- `03-onboarding.md` — `commands/onboarding.ts`: language resolution, the Markdown
  structure, the hand-maintained Go deeper list, `--write` and the JSON payload.
- `04-map.md` — `commands/map.ts` and `mapAreas.ts`: target resolution (area, then
  file), area and file views, the project map without areas.
- `05-flow.md` — `commands/flow.ts`: the alias of `trace --diagram`.
- `07-config.md` — `commands/config.ts`: the `--local` flag, key masking, model
  selection.
- `08-doctor.md` — `commands/doctor.ts`: why it re-runs checks instead of trusting
  the snapshot, including the MCP health check.
- `09-mcp.md` — `commands/mcp.ts` and `src/mcp/`: stdout as a protocol,
  `run*` reuse, snapshot provider, refresher and lock, resources, tests.
- `10-trace-data.md` — `commands/trace.ts`: the shared core behind `trace` and
  `data`, target resolution, `--diagram`.
