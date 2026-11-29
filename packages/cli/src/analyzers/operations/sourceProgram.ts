import { ts } from "ts-morph";
import type { ScannedFile } from "../analysis/index.js";
import { LineIndex } from "../analysis/lineIndex.js";
import { AstroPreprocessor, SveltePreprocessor, VuePreprocessor } from "../analysis/preprocessors/index.js";
import type { ImportResolver } from "../graph/index.js";

/**
 * A TypeScript program over the scanned files, used to follow a call to the
 * function it runs. Nothing is read from disk: packages stay unresolved, and
 * local imports resolve exactly as in the dependency graph.
 */
export type SourceProgram = {
  checker: ts.TypeChecker;
  paths: string[];
  get(path: string): ts.SourceFile | undefined;
  pathOf(node: ts.Node): string;
  lineOf(node: ts.Node): number;
};

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const PREPROCESSORS = [new VuePreprocessor(), new SveltePreprocessor(), new AstroPreprocessor()];
// ts rescans a line for comments once per statement; see the analyzer's limit.
const MAX_LINE_LENGTH = 50_000;

const EXTENSIONS: Record<string, ts.Extension> = {
  ts: ts.Extension.Ts,
  tsx: ts.Extension.Tsx,
  js: ts.Extension.Js,
  jsx: ts.Extension.Jsx,
  mts: ts.Extension.Mts,
  cts: ts.Extension.Cts,
  mjs: ts.Extension.Mjs,
  cjs: ts.Extension.Cjs
};

type Virtual = { path: string; text: string; lineOffset: number };

function virtualFile(file: ScannedFile): Virtual | undefined {
  if (file.oversize || file.path.endsWith(".d.ts")) return undefined;
  if (file.content.split("\n").some((line) => line.length > MAX_LINE_LENGTH)) return undefined;
  if (SCRIPT.test(file.path)) return { path: file.path, text: file.content, lineOffset: 0 };

  const preprocessor = PREPROCESSORS.find((candidate) => candidate.extensions.includes(file.extension));
  const extracted = preprocessor?.extract(file.content, file.path);
  if (!extracted) return undefined;
  const extension = extracted.virtualExtension ?? (extracted.language === "ts" ? ".ts" : ".js");
  return { path: `${file.path}${extension}`, text: extracted.code, lineOffset: extracted.lineOffset };
}

export function createSourceProgram(files: ScannedFile[], resolve: ImportResolver): SourceProgram {
  const virtuals = new Map<string, Virtual>();
  const realByVirtual = new Map<string, string>();
  for (const file of files) {
    const virtual = virtualFile(file);
    if (!virtual) continue;
    virtuals.set(file.path, virtual);
    realByVirtual.set(`/${virtual.path}`, file.path);
  }

  const sources = new Map<string, ts.SourceFile>();
  const sourceFor = (fileName: string): ts.SourceFile | undefined => {
    const cached = sources.get(fileName);
    if (cached) return cached;
    const real = realByVirtual.get(fileName);
    if (real === undefined) return undefined;
    const source = ts.createSourceFile(fileName, virtuals.get(real)!.text, ts.ScriptTarget.ES2022, true);
    sources.set(fileName, source);
    return source;
  };

  const host: ts.CompilerHost = {
    getSourceFile: sourceFor,
    getDefaultLibFileName: () => "/lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => realByVirtual.has(fileName),
    readFile: (fileName) => {
      const real = realByVirtual.get(fileName);
      return real === undefined ? undefined : virtuals.get(real)!.text;
    },
    resolveModuleNameLiterals: (literals, containingFile) => literals.map((literal) => {
      const from = realByVirtual.get(containingFile);
      const target = from === undefined ? null : resolve(from, literal.text);
      const virtual = target ? virtuals.get(target) : undefined;
      if (!virtual) return { resolvedModule: undefined };
      const extension = EXTENSIONS[virtual.path.slice(virtual.path.lastIndexOf(".") + 1)]!;
      return { resolvedModule: { resolvedFileName: `/${virtual.path}`, extension } };
    })
  };

  const program = ts.createProgram({
    rootNames: [...realByVirtual.keys()],
    options: {
      allowJs: true,
      noLib: true,
      noEmit: true,
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: []
    },
    host
  });

  const lines = new Map<ts.SourceFile, LineIndex>();
  const pathOf = (node: ts.Node) => realByVirtual.get(node.getSourceFile().fileName)!;

  return {
    checker: program.getTypeChecker(),
    paths: [...virtuals.keys()],
    get: (path) => {
      const virtual = virtuals.get(path);
      return virtual ? program.getSourceFile(`/${virtual.path}`) : undefined;
    },
    pathOf,
    lineOf: (node) => {
      const source = node.getSourceFile();
      let index = lines.get(source);
      if (!index) {
        index = new LineIndex(source.text);
        lines.set(source, index);
      }
      return index.lineAt(node.getStart(source)) + virtuals.get(pathOf(node))!.lineOffset;
    }
  };
}
