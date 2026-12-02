export type OnboardingLanguage = "en" | "id";

export interface StartHereItem {
  path: string;
  reason: string;
  order: number;
}

export interface FeatureSummary {
  name: string;
  what: string;
  entryFile?: string;
}

export interface AreaRow {
  name: string;
  operations: number;
  writes: string[];
  /** Operations with no access check DevMap could follow; absent when none of the area answers requests (commands, library functions). */
  noCheck?: number;
}

export interface TraceFirstItem {
  /** An operation id that `devmap trace` accepts. */
  operation: string;
  model: string;
}

export interface ConceptualStep {
  step: string;
}

export interface OnboardingModel {
  language: OnboardingLanguage;

  projectName: string;
  tagline: string;
  stackLine: string;

  whatThisIs: string;
  howItWorks: ConceptualStep[];
  features: FeatureSummary[];
  /** From the operation map; empty for a project without operations. */
  areas: AreaRow[];
  /** Areas in the map; `areas` holds the largest. */
  areaTotal: number;
  traceFirst: TraceFirstItem[];
  /** What the map cannot see: project-wide checks and operations that are only partly followed. */
  mapLimits: string[];
  startHere: StartHereItem[];

  generatedAt: string;
  isStale: boolean;
}
