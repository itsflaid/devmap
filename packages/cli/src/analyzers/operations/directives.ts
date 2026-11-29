import { ts } from "ts-morph";

/** `"use client"` and `"use server"` at the top of a module. */
export function hasDirective(source: ts.SourceFile, directive: "use client" | "use server"): boolean {
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false;
    if (statement.expression.text === directive) return true;
  }
  return false;
}

// Hooks and decorators that only exist in code the browser runs.
const BROWSER_MARKER = new RegExp(
  "\\b(?:use(?:State|Effect|LayoutEffect|Ref|Context|Reducer|Transition|ActionState|Optimistic|Action|Router"
  + "|SearchParams|Pathname|Params|Navigate|Fetcher|Submit|SWR\\w*|Query|Mutation|Form|Signal)"
  + "|createSignal|createResource|createEffect|onMount)\\s*[(<]|\\bcomponent\\$\\(|@Component\\("
);

/** Server code: what it calls is not a call the browser makes. */
export function isServerModule(source: ts.SourceFile | undefined): boolean {
  return source !== undefined && (hasDirective(source, "use server")
    || source.statements.some((statement) => ts.isImportDeclaration(statement)
      && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === "server-only"));
}

export function isBrowserModule(source: ts.SourceFile | undefined, path: string): boolean {
  // A single-file component without a script has no source, and still renders in the browser.
  if (/\.(?:vue|svelte)$/.test(path)) return true;
  return source !== undefined && (hasDirective(source, "use client") || BROWSER_MARKER.test(source.text));
}
