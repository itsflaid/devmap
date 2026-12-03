import assert from "node:assert/strict";
import test from "node:test";
import { detectCapabilities } from "../src/analyzers/detectors/capabilityDetector.js";

const graph = (names: string[]) => ({
  entities: names.map((name) => ({ name, fields: [], relations: [], source: "prisma" as const })),
  relations: [],
  entityNames: names,
  source: "prisma" as const
});

const api = (path: string, methods: string[]) => ({
  path,
  file: `src/app/api${path.replace(/^\/api/, "")}/route.ts`,
  kind: "api" as const,
  methods
});
