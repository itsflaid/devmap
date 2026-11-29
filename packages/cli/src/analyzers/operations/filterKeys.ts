import { ts } from "ts-morph";
import { propertyKeyName, unwrapExpression } from "../detectors/astUtils.js";

export type Filter = { filter?: string[]; dynamicFilter?: boolean };

// Keys that compare a value rather than name a field.
const OPERATORS = new Set([
  "equals", "not", "in", "notIn", "lt", "lte", "gt", "gte", "contains", "startsWith",
  "endsWith", "mode", "has", "hasSome", "hasEvery", "isEmpty", "path", "search"
]);
// Relation filters: the fields below them belong to the relation.
const RELATION_OPERATORS = new Set(["some", "every", "none", "is", "isNot"]);
const MAX_DEPTH = 3;

/** Field names of a literal Prisma-style `where` value. */
export function readWhere(expression: ts.Expression): Filter {
  const keys: string[] = [];
  let dynamic = false;

  const visit = (value: ts.Expression, prefix: string, depth: number, into: string[]): void => {
    const node = unwrapExpression(value);
    if (!ts.isObjectLiteralExpression(node)) {
      dynamic = true;
      return;
    }
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        dynamic = true;
        continue;
      }
      const name = property.name ? propertyKeyName(property.name) : undefined;
      if (name === undefined) {
        dynamic = true;
        continue;
      }

      if (name === "AND" || name === "OR" || name === "NOT") {
        if (!ts.isPropertyAssignment(property)) {
          dynamic = true;
          continue;
        }
        const initializer = unwrapExpression(property.initializer);
        const branches = ts.isArrayLiteralExpression(initializer) ? initializer.elements : [initializer];
        const inner: string[] = [];
        for (const branch of branches) visit(branch, prefix, depth, inner);
        // AND narrows like plain keys do; OR and NOT must stay visible as such.
        if (name === "AND") into.push(...inner);
        else if (inner.length > 0) into.push(`${name}(${[...new Set(inner)].join(", ")})`);
        continue;
      }

      if (RELATION_OPERATORS.has(name) && ts.isPropertyAssignment(property)) {
        visit(property.initializer, prefix, depth, into);
        continue;
      }
      if (OPERATORS.has(name) && prefix !== "") continue;

      const child = ts.isPropertyAssignment(property) ? unwrapExpression(property.initializer) : undefined;
      if (child && ts.isObjectLiteralExpression(child) && depth < MAX_DEPTH && namesFields(child)) {
        visit(child, `${prefix}${name}.`, depth + 1, into);
      } else {
        into.push(`${prefix}${name}`);
      }
    }
  };

  visit(expression, "", 1, keys);
  return {
    ...(keys.length > 0 ? { filter: [...new Set(keys)] } : {}),
    ...(dynamic ? { dynamicFilter: true } : {})
  };
}

/** True when an object holds field names (a relation filter), not only comparisons. */
function namesFields(object: ts.ObjectLiteralExpression): boolean {
  return object.properties.some((property) => {
    const name = property.name ? propertyKeyName(property.name) : undefined;
    return name !== undefined && !OPERATORS.has(name);
  });
}
