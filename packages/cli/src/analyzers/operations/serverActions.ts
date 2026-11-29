import { ts } from "ts-morph";
import { isArchitectureSource } from "../graph/index.js";
import { hasDirective } from "./directives.js";
import { moduleExports, resolveValue, valueOf, type Resolved } from "./handlers.js";
import { functionsOf } from "./resolve.js";
import type { SourceProgram } from "./sourceProgram.js";

/** Functions exported from a `"use server"` module: callable from the client. */

export type ServerAction = {
  name: string;
  declaration: ts.Declaration;
  resolved: Resolved;
};

export function findServerActions(program: SourceProgram): ServerAction[] {
  const actions: ServerAction[] = [];

  for (const path of program.paths) {
    const source = program.get(path);
    if (!source || !isArchitectureSource(path) || !hasDirective(source, "use server")) continue;

    for (const [name, declaration] of moduleExports(source, program)) {
      if (declaration.getSourceFile() !== source) continue;
      const resolved = resolveValue(valueOf(declaration), declaration, program);
      // Constants and schemas exported beside the actions are not actions.
      if (resolved.wrappers.length === 0 && functionsOf(declaration, program).length === 0) continue;
      actions.push({ name, declaration, resolved: { ...resolved, file: path, line: program.lineOf(declaration) } });
    }
  }

  return actions;
}
