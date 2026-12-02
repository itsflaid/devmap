import { ts } from "ts-morph";
import { isArchitectureSource } from "../graph/index.js";
import { unwrapExpression } from "../detectors/astUtils.js";
import { moduleExports, resolveValue, stringConstant, valueOf, type Resolved } from "./handlers.js";
import { declarationsOf, functionsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";

/**
 * What a project offers when nothing answers requests: the commands of a CLI
 * and the functions a library exports. Both are used only when the map has no
 * endpoint, procedure, page or action.
 */

export type Found = {
  /** `config model` for a subcommand, the exported name for a library function. */
  name: string;
  resolved: Resolved;
};

export type Fallback = { found: Found[]; limits: string[] };

/** Past this many exported functions the list is a dump of a barrel file, not an API. */
export const EXPORT_LIMIT = 200;

const MAX_CHAIN = 40;
const MAX_PARENTS = 4;
const ROOT_PARAMETER = /^(?:program|cli|app|command|root)$/i;

/**
 * `program.command("map [target]").action(handler)` and `new Command("map").action(handler)`;
 * a subcommand is named after its parent. A command whose name is not certain is left out
 * rather than guessed.
 */
export function findCommands(program: SourceProgram): Fallback {
  const found: Found[] = [];
  let addedByParent = false;

  for (const path of program.paths) {
    const source = program.get(path);
    if (!source || !isArchitectureSource(path)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        if (node.expression.name.text === "addCommand") addedByParent = true;
        if (node.expression.name.text === "action" && node.arguments.length === 1) {
          const name = commandName(node.expression.expression, program);
          if (name) {
            const handler = node.arguments[0];
            found.push({ name, resolved: resolveValue(handler, handler, program) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  const limits = found.length > 0 && addedByParent
    ? ["Commands registered with addCommand are listed without the command they were added to."]
    : [];
  return { found, limits };
}

/** The words that name a command: `"map [target]"` gives `map`; arguments and aliases are left out. */
function wordsOf(literal: string | undefined): string[] {
  return (literal?.split(",")[0].split(/\s+/) ?? []).filter((word) => word && !/^[<[]/.test(word));
}

/** The name given by `.command("x")`, `.name("x")` or `new Command("x")` in a chain, or undefined. */
function commandName(receiver: ts.Expression, program: SourceProgram, parents = 0): string | undefined {
  let expression = unwrapExpression(receiver);

  // `.option(...)`, `.argument(...)` and `.description(...)` keep the chain going until the name appears.
  for (let step = 0; step < MAX_CHAIN; step += 1) {
    if (ts.isNewExpression(expression)) {
      return ts.isIdentifier(expression.expression) && expression.expression.text === "Command"
        ? wordsOf(stringConstant(expression.arguments?.[0], program)).join(" ") || undefined
        : undefined;
    }
    if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) return undefined;
    const callee = expression.expression;
    const method = callee.name.text;
    if ((method === "command" || method === "name") && expression.arguments.length > 0) {
      const words = wordsOf(stringConstant(expression.arguments[0], program));
      if (words.length === 0) return undefined;
      if (method === "name") return words.join(" ");
      const parent = parents < MAX_PARENTS ? parentName(callee.expression, program, parents + 1) : undefined;
      return parent === undefined ? undefined : [parent, ...words].filter(Boolean).join(" ");
    }
    expression = unwrapExpression(callee.expression);
  }
  return undefined;
}

/**
 * The command a subcommand hangs from: "" for the root program, a name, or undefined when it
 * cannot be told (a reused variable, a runtime name, a parameter that is not the program).
 */
function parentName(receiver: ts.Expression, program: SourceProgram, parents: number): string | undefined {
  const expression = unwrapExpression(receiver);
  if (ts.isCallExpression(expression) || ts.isNewExpression(expression)) {
    const named = commandName(expression, program, parents);
    if (named !== undefined) return named;
    return ts.isNewExpression(expression) && !expression.arguments?.length ? "" : undefined;
  }
  if (!ts.isIdentifier(expression)) return undefined;

  const declarations = declarationsOf(expression, program);
  if (declarations.length === 0) return "";
  const declaration = declarations[0];
  if (declarations.length > 1) return undefined;
  if (ts.isParameter(declaration)) return ROOT_PARAMETER.test(expression.text) ? "" : undefined;
  if (!ts.isVariableDeclaration(declaration)) return undefined;
  // A `let` can be assigned another command later.
  if (!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
  if (!declaration.initializer) return undefined;
  return parentName(declaration.initializer, program, parents);
}

/** Functions exported by the files a package publishes, followed through re-exports. */
export function findExports(program: SourceProgram, entryFiles: string[]): Fallback {
  const found: Found[] = [];
  const seen = new Set<ts.Declaration>();

  for (const path of entryFiles) {
    const source = program.get(path);
    if (!source || !isArchitectureSource(path)) continue;
    for (const [name, declaration] of moduleExports(source, program)) {
      if (seen.has(declaration)) continue;
      const resolved = resolveValue(valueOf(declaration), declaration, program);
      // Constants and types exported beside the functions are not operations.
      if (resolved.wrappers.length === 0 && functionsOf(declaration, program).length === 0) continue;
      seen.add(declaration);
      found.push({
        name,
        resolved: { ...resolved, file: program.pathOf(declaration), line: program.lineOf(declaration) }
      });
    }
  }
  if (found.length === 0) return { found, limits: [] };

  const limits = ["Only functions exported from the package root are listed: classes, default exports and subpath exports are not."];
  if (found.length > EXPORT_LIMIT) {
    limits.push(`${found.length} functions are exported; the first ${EXPORT_LIMIT} are listed.`);
    found.length = EXPORT_LIMIT;
  }
  return { found, limits };
}
