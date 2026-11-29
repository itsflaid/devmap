import { ts } from "ts-morph";
import { unwrapExpression } from "../detectors/astUtils.js";
import type { SourceProgram } from "./sourceProgram.js";

/** From a name or expression to the function bodies it can run. */

export function declarationsOf(expression: ts.Node, program: SourceProgram): ts.Declaration[] {
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  let symbol = ts.isShorthandPropertyAssignment(expression)
    ? program.checker.getShorthandAssignmentValueSymbol(expression)
    : program.checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = program.checker.getAliasedSymbol(symbol);
  return symbol?.declarations ?? [];
}

/**
 * Follows variables, properties, re-exports and wrapper calls. A call such as
 * `withAuth(handler)` or `t.procedure.use(guard)` yields the functions passed in
 * and those of the chain it extends.
 */
export function functionsOf(
  node: ts.Node,
  program: SourceProgram,
  seen: Set<ts.Node> = new Set()
): ts.FunctionLikeDeclaration[] {
  if (seen.has(node)) return [];
  seen.add(node);
  const next = (child: ts.Node) => functionsOf(child, program, seen);

  if (
    ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)
    || ts.isGetAccessorDeclaration(node)
  ) {
    return node.body ? [node] : [];
  }
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
    return node.initializer ? next(node.initializer) : [];
  }
  if (ts.isPropertyAssignment(node)) return next(node.initializer);
  if (ts.isExportAssignment(node)) return next(node.expression);
  if (ts.isShorthandPropertyAssignment(node) || ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    return declarationsOf(node, program).flatMap(next);
  }
  // `export const { GET, POST } = handlers`
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && ts.isIdentifier(node.name)) {
    const source = node.parent.parent;
    if (!ts.isVariableDeclaration(source) || !source.initializer) return [];
    const key = node.propertyName && ts.isIdentifier(node.propertyName) ? node.propertyName.text : node.name.text;
    const type = program.checker.getTypeAtLocation(source.initializer);
    return (program.checker.getPropertyOfType(type, key)?.declarations ?? []).flatMap(next);
  }
  if (ts.isCallExpression(node)) {
    const fromArguments = node.arguments
      .filter((argument) =>
        ts.isFunctionLike(argument) || ts.isIdentifier(argument)
        || ts.isPropertyAccessExpression(argument) || ts.isCallExpression(argument))
      .flatMap(next);
    const callee = unwrapExpression(node.expression);
    const fromChain = ts.isPropertyAccessExpression(callee) ? next(callee.expression) : [];
    return [...fromChain, ...fromArguments];
  }
  if (ts.isExpression(node)) {
    const inner = unwrapExpression(node);
    return inner !== node ? next(inner) : [];
  }
  return [];
}

/** `this.users.find` → `users.find`, kept on one line. */
export function calleeName(expression: ts.Expression): string {
  return unwrapExpression(expression)
    .getText()
    .replace(/\s+/g, "")
    .replace(/^this\./, "")
    .replace(/\(.*\)/, "()")
    .slice(0, 60);
}
