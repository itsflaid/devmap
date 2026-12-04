# 12. AI Providers

**Source:** `packages/cli/src/ai/`

This folder talks to Groq, OpenRouter and custom endpoints reliably over an
unreliable network, and holds the two optional AI passes of `devmap analyze`.
Before 0.11 it also held a context builder (retrieval for `devmap explain`) and
flow narration; both were removed with `explain`.

## `AiClient` — one interface, two implementations

```ts
export interface AiClient {
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>;
  stream?(request: AiCompletionRequest, onDelta: AiDeltaHandler): Promise<AiCompletionResult>;
}
```

`GroqClient` and `OpenRouterClient` both implement this. `provider.ts`'s
`createAiClient(config)` is the only place that picks between them — every
other AI-facing module (`domainInference.ts`, `snapshotEnrichment.ts`,
`commands/analyze.ts`) is written against `AiClient` and never imports
either concrete class. Switching providers never touches call sites.

### `resolveAiRouting()` — where "auto" resolves to a real model

```ts
export function resolveAiRouting(config: DevmapConfig, task: AiTask) {
  if (config.model !== "auto") return { model: config.model, fallbackModels: [] };
  if (config.provider === "openrouter") return { model: OPENROUTER_FREE_MODEL, fallbackModels: [] };
  return { model: DEFAULT_AI_MODELS[task], fallbackModels: DEFAULT_AI_FALLBACKS[task] };
}
```

Only Groq gets a fallback *chain* per task (`analyze` is the only task left,
with its own primary + fallbacks — see below).
OpenRouter's `"auto"` path resolves to a single free model with no chain —
there's no equivalent curated fallback list for OpenRouter today.

## `GroqClient` — the more defensive of the two

Groq gets meaningfully more resilience code than OpenRouter, for a
concrete reason: Groq's hosted model catalog changes over time (models get
deprecated/decommissioned), so the client has to defend against both
transient failures *and* a configured model simply no longer existing.

**Model chain, not single retry.** `resolveModelChain()` builds an ordered,
deduplicated list — `[request.model, ...fallbackModels, ...legacy
fallbackModel]` — and `complete()`/`stream()` walk it in order, stopping at
the first success:

```ts
for (const model of resolveModelChain(request)) {
  const result = await this.requestModel(request, model);
  if (result.ok) return result.result;
  lastError = result.error;
  if (!result.canFallback) throw result.error;
}
```

**`shouldTryFallback()` decides which failures are worth burning a fallback
model on:**

```ts
return status === 429
  || status >= 500
  || status === 404
  || (status === 400 && /model|decommissioned|not available|not found|permission/i.test(message));
```

Rate limits and server errors always fall through to the next model. A 400
only triggers fallback if the *message text* itself indicates a model
problem — an invalid-key or malformed-request 400 shouldn't burn through
every fallback model just to fail identically on each one; those errors
throw immediately instead (`canFallback: false`).

**Exponential backoff specifically for 429s**, separate from the
model-fallback chain:

```ts
const delay = Math.min(readRetryDelay(response) * (2 ** retryAttempt), MAX_RATE_LIMIT_DELAY_MS);
```

Up to 3 retries *on the same model* before that model is considered
exhausted and the chain moves to the next one. `readRetryDelay()` honors
the server's `retry-after` header when present, falling back to a 1s base.

**`EXCLUDED_MODEL_PATTERNS`** — when listing available models (used by the
interactive model picker in `devmap init`/`devmap config model`, ch.
commands 1/7), ten regexes filter out anything that isn't a plain chat
model: Whisper (speech-to-text), prompt-guard/safety classifiers, the
`compound-beta` orchestration models, TTS, vision-only and LLaVA models,
embeddings, speculative-decoding variants, and rerankers. Without this
filter, the picker would list models that return HTTP errors the instant
you send them a normal chat completion request. `PREFERRED_MODELS` then
sorts three known-good models to the top of whatever remains.

## `OpenRouterClient` — simpler, by design

No retry/backoff loop, no model-exclusion filtering, no curated fallback
list — OpenRouter's own routing (`models: [...]` array in the request
body, used when `resolveModels()` produces more than one candidate) is
allowed to do that job itself rather than DevMap reimplementing it
client-side. The two clients intentionally aren't symmetric; Groq's extra
code exists because Groq specifically needs it, not because of an
inconsistency worth fixing.

## Streaming: parsed twice, nearly identically

Both clients implement SSE stream parsing — buffer incoming chunks, split
on blank-line-delimited events, extract `data:` lines, accumulate `delta`
content while forwarding it live via `onDelta`, stop at a literal `[DONE]`
sentinel. This is genuinely duplicated (not shared via a common helper)
because the two providers' payload shapes differ enough
(`payload.usage` vs. Groq's `payload.usage ?? payload.x_groq?.usage`) that
a shared implementation would need provider-specific hooks anyway.
`completion.ts`'s `completeWithOptionalStreaming()` is the one place that
doesn't care which client it's holding — it checks `client.stream`
existing at all before deciding whether to stream, and renders whatever
comes through via `output.markdownStream()`.

## Prompts: one shared discipline

**Source:** `prompts.ts`

`buildAnalyzeMessages` is the only chat prompt left (the `analyze` task): a
`system` + `user` pair built from the snapshot. Its system prompt, like ch. 11's
domain-inference prompt and the file-purpose prompt below, restates the same
constraint — *"only restate what's in the supplied data, do not invent
modules/files/behavior."* Across every AI call in the codebase the model is scoped
to elaborate on static-analysis facts, never to reason freely about the codebase.
No call sends raw source files: domain inference sends metadata, enrichment sends
paths, export and import names.

## Snapshot enrichment — the other AI pass, and why it's separate from domain inference

**Source:** `snapshotEnrichment.ts`

This runs (also optionally, also gracefully-degrading) during
`devmap analyze` to upgrade `purpose`/`searchTerms` fields of **files** from their
auto-generated static defaults to AI-written, more specific ones, batched 20 at a
time (`FILE_BATCH_SIZE`) to keep each request small. Before 0.11 a second request
also reworded feature terms; that is gone.

This is a different concern from ch. 11's domain inference: domain inference
reasons about the whole project and returns a domain and summary; enrichment only
*rewords existing fields* the static pipeline already populated, and only for files
that clear an eligibility bar (`selectEligibleFiles`): not `test` or `docs` scope,
and either a critical file, `importance >= 20`, or a match for
`isSemanticEnrichmentCandidate()` (a narrow regex for auth/session-shaped files).

Every AI-written value is still passed through the same normalization the static
pipeline would apply — `normalizeSearchTerms()` rejects vague terms (`"data"`,
`"logic"`, `"handler"`, ...) — so the AI is allowed to improve wording, never to
reintroduce the generic filler the static pass was designed to avoid.

## See also

- Ch. 11 for the sibling AI pass (domain inference) and why its prompt
  discipline mirrors this chapter's
- Ch. 14 for `DevmapConfig`, the input to `createAiClient`/
  `resolveAiRouting`
