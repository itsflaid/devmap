export {
  SNAPSHOT_SCHEMA_VERSION,
  createProjectMap,
  createProjectFingerprint,
} from "./projectMap.js";
export type {
  FileScope,
  FileIndexEntry,
  ProjectMap,
} from "./projectMap.js";

export {
  AnalyzerRegistry,
  analyzeFiles,
} from "./analyzerRegistry.js";

export {
  HeuristicAnalyzer,
  FallbackAnalyzer,
} from "./heuristicAnalyzer.js";

export {
  detectProjectMetadata,
  allFrameworks,
  languageLabel,
} from "./projectMetadata.js";
export type {
  ProjectLanguage,
  PackageManager,
  ProjectType,
  WorkspaceType,
  ProjectMetadata,
} from "./projectMetadata.js";
