# 5. Signal Registry

**Source:** `packages/cli/src/analyzers/registry/`

Two consumers read the same underlying data: external service detection (ch. 3)
and AI-provider detection (ch. 12). That data lives here, as one
`SignalDescriptor` per provider, split into per-domain files (`auth.ts`,
`payments.ts`, `email.ts`, `ai-providers.ts` and a few more) and combined by
`index.ts`.

Before 0.11 the registry also held broad keyword signals ("Payments", "Search",
"AI Integration") for feature detection. Features were removed, so those
descriptors, `genericTerms`, `importOnly` and `minimumDistinctFiles` are gone.

This chapter is short on purpose: adding a provider is one of the most common
small contributions this codebase invites.

## One descriptor shape, two categories

```ts
export type SignalCategory = "provider" | "ai-provider";

export type SignalDescriptor = {
  name: string;
  category: SignalCategory;
  importNames?: string[];         // exact package names, e.g. "stripe"
  importPrefixes?: string[];      // package name prefixes, e.g. "@langchain/"
  contentSignals?: string[];      // string literals to grep for in file content
  hosts?: string[];               // hostnames, e.g. "api.groq.com"
};
```

`payments.ts` is a complete example:

```ts
export const DESCRIPTORS: SignalDescriptor[] = [
  { name: "Stripe", category: "provider", importNames: ["stripe"] },
  { name: "Midtrans", category: "provider", importNames: ["midtrans"] },
];
```

## `index.ts` — one list, derived views

`REGISTRY_DESCRIPTORS` is the flat concatenation of every domain file's
`DESCRIPTORS` export. Everything else in `index.ts` is a derived view computed
once at module load:

- **`SERVICES`** — for each name in a hardcoded `SERVICE_NAMES` list (`Prisma`,
  `Supabase`, `Stripe`, `NextAuth`, `Midtrans`, `Resend`, `Cloudinary`,
  `Firebase`, `OpenAI`, `Groq`, `OpenRouter`), look up its descriptor and pull
  `importNames`. Consumed by `serviceDetector.ts` (ch. 3) as
  `Array<[needleList, serviceName]>`. `requireProviderDescriptor()` **throws** if
  a name in `SERVICE_NAMES` has no descriptor with `importNames`: adding a name
  without its package breaks the build instead of silently detecting nothing.
- **`SOURCE_SERVICE_SIGNALS`** — the same list, but pulling `contentSignals`, for
  services detected by scanning file *content* (a hardcoded `api.groq.com`
  string) rather than declared dependencies.
- **`isAiProviderImport()` / `hasAiProviderUrl()`** — built from every
  `category: "ai-provider"` descriptor's `importNames`, `importPrefixes` and
  `hosts`, deduplicated into flat sets, so capability detection can ask "is this
  an AI provider integration?" without owning a second provider list.

## Adding a new signal

Adding a new payment provider is a one-line change in one existing file:

```ts
// payments.ts
{ name: "LemonSqueezy", category: "provider", importNames: ["@lemonsqueezy/lemonsqueezy.js"] },
```

A new domain (not a new provider in an existing domain) needs a new file with the
same `DESCRIPTORS: SignalDescriptor[]` export, then one import and one spread line
in `REGISTRY_DESCRIPTORS`. To make the service show up in `externalServices`, add
its name to `SERVICE_NAMES`.

## See also

- Ch. 3 for how `SERVICES` / `SOURCE_SERVICE_SIGNALS` feed `detectExternalServices()`
- Ch. 7 for capability detection's use of the AI-provider helpers
