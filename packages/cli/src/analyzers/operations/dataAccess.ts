import { ts } from "ts-morph";
import { propertyKeyName, stringValue, unwrapExpression, walk } from "../detectors/astUtils.js";
import { readWhere, type Filter } from "./filterKeys.js";
import type { SourceProgram } from "./sourceProgram.js";

/** Recognises Prisma, Drizzle, TypeORM repository, Supabase and raw SQL calls. */

export type Access = Filter & { model: string; operation: string; access: "read" | "write" };

export type DataModels = {
  /** `prisma.userProfile` is the model `UserProfile`. */
  prisma: Map<string, string>;
  /** Declarations of Drizzle tables, by variable name. */
  drizzle: Map<string, ts.Declaration[]>;
  /** Prisma relation fields: model, then field name, then the model it points to. */
  relations: Map<string, Map<string, string>>;
};

export type PrismaRelation = { model: string; field: string; target: string };

export const RAW_SQL = "(raw SQL)";

const PRISMA_READ = new Set([
  "findMany", "findUnique", "findFirst", "findUniqueOrThrow", "findFirstOrThrow",
  "count", "aggregate", "groupBy"
]);
const PRISMA_WRITE = new Set([
  "create", "createMany", "createManyAndReturn", "update", "updateMany",
  "updateManyAndReturn", "upsert", "delete", "deleteMany"
]);
const PRISMA_RECEIVER = /(?:prisma|db|database|client|orm|tx|trx|transaction)$/i;
const PRISMA_ARGUMENTS = new Set(["where", "data", "select", "include", "orderBy", "create", "update", "take", "skip", "by", "_count"]);

const REPOSITORY_READ = /^(?:find|findOne|findOneBy|findOneOrFail|findOneByOrFail|findBy|findAndCount|findAndCountBy|count|countBy|exists|existsBy|createQueryBuilder)$/;
const REPOSITORY_WRITE = /^(?:save|insert|update|delete|remove|softDelete|softRemove|restore|upsert|increment|decrement)$/;

const TABLE_FACTORY = /(?:^|\.)(?:pgTable|mysqlTable|sqliteTable|table)$/;

export function collectDataModels(
  program: SourceProgram,
  prismaModels: string[],
  prismaRelations: PrismaRelation[] = []
): DataModels {
  const drizzle = new Map<string, ts.Declaration[]>();

  for (const path of program.paths) {
    const source = program.get(path);
    if (!source || !/Table|\.table\(/.test(source.text)) continue;
    const factories = new Set<string>();
    walk(source, (node) => {
      if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
      const call = unwrapExpression(node.initializer);
      if (!ts.isCallExpression(call)) return;
      const callee = call.expression.getText(source);
      if (callee === "pgTableCreator" || callee === "mysqlTableCreator" || callee === "sqliteTableCreator") {
        factories.add(node.name.text);
      } else if (
        (TABLE_FACTORY.test(callee) || factories.has(callee))
        && stringValue(call.arguments[0]) !== undefined
        && call.arguments.length > 1
      ) {
        drizzle.set(node.name.text, [...(drizzle.get(node.name.text) ?? []), node]);
      }
    });
  }

  return {
    prisma: new Map(prismaModels.map((name) => [name.charAt(0).toLowerCase() + name.slice(1), name])),
    drizzle,
    relations: groupRelations(prismaRelations)
  };
}

function groupRelations(relations: PrismaRelation[]): Map<string, Map<string, string>> {
  const grouped = new Map<string, Map<string, string>>();
  for (const { model, field, target } of relations) {
    const fields = grouped.get(model) ?? new Map<string, string>();
    fields.set(field, target);
    grouped.set(model, fields);
  }
  return grouped;
}

export function readDataAccess(
  call: ts.CallExpression,
  models: DataModels,
  program: SourceProgram
): Access | undefined {
  const callee = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const operation = callee.name.text;
  const target = unwrapExpression(callee.expression);

  return prismaAccess(call, operation, target, models)
    ?? drizzleAccess(call, operation, target, models, program)
    ?? repositoryAccess(call, operation, target, program)
    ?? supabaseAccess(call, operation, target)
    ?? rawAccess(operation);
}

// `connect`, `disconnect` and `set` only link rows, so they leave the related table as it is.
const NESTED_WRITES = new Set([
  "create", "createMany", "connectOrCreate", "update", "updateMany", "upsert", "delete", "deleteMany"
]);
const NESTED_DEPTH = 3;

/**
 * Writes a Prisma call makes to related tables through its `data`: `message.create({ data: {
 * checklistItems: { create: [...] } } })` also writes `ChecklistItem`. Relation names come from
 * the schema, never from guessing at plurals.
 */
export function readNestedWrites(call: ts.CallExpression, models: DataModels): Access[] {
  const callee = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || !["create", "update", "upsert"].includes(callee.name.text)) return [];
  const target = unwrapExpression(callee.expression);
  if (!ts.isPropertyAccessExpression(target) || !PRISMA_RECEIVER.test(target.expression.getText())) return [];
  const model = models.prisma.get(target.name.text);
  const [first] = call.arguments;
  const options = first ? unwrapExpression(first) : undefined;
  if (!model || !options || !ts.isObjectLiteralExpression(options)) return [];

  const found = new Map<string, Access>();
  const visit = (object: ts.ObjectLiteralExpression, owner: string, depth: number) => {
    const relations = models.relations.get(owner);
    if (!relations || depth > NESTED_DEPTH) return;
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        for (const spread of spreadLiterals(unwrapExpression(property.expression))) visit(spread, owner, depth);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) continue;
      const related = relations.get(propertyKeyName(property.name) ?? "");
      const value = unwrapExpression(property.initializer);
      if (!related || !ts.isObjectLiteralExpression(value)) continue;
      for (const step of value.properties) {
        const key = ts.isPropertyAssignment(step) && step.name ? propertyKeyName(step.name) : undefined;
        if (!key || !NESTED_WRITES.has(key)) continue;
        found.set(`${related}.${key}`, { model: related, operation: key, access: "write" });
        for (const inner of literalsOf(unwrapExpression((step as ts.PropertyAssignment).initializer))) {
          visit(inner, related, depth + 1);
        }
      }
    }
  };

  // `upsert` carries two bodies, and `update` calls on a nested level wrap theirs in `data`.
  for (const property of options.properties) {
    const key = ts.isPropertyAssignment(property) && property.name ? propertyKeyName(property.name) : undefined;
    if (key !== "data" && key !== "create" && key !== "update") continue;
    for (const body of literalsOf(unwrapExpression((property as ts.PropertyAssignment).initializer))) visit(body, model, 1);
  }
  return [...found.values()];
}

/** `...(flag && { items: {...} })` and `...(flag ? { a } : { b })`: the objects that may be spread in. */
function spreadLiterals(value: ts.Expression): ts.ObjectLiteralExpression[] {
  if (ts.isObjectLiteralExpression(value)) return [value];
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return spreadLiterals(unwrapExpression(value.right));
  }
  if (ts.isConditionalExpression(value)) {
    return [...spreadLiterals(unwrapExpression(value.whenTrue)), ...spreadLiterals(unwrapExpression(value.whenFalse))];
  }
  return [];
}

function literalsOf(value: ts.Expression): ts.ObjectLiteralExpression[] {
  if (ts.isObjectLiteralExpression(value)) {
    const wrapped = value.properties.flatMap((property) =>
      ts.isPropertyAssignment(property) && property.name && ["data", "create", "update"].includes(propertyKeyName(property.name) ?? "")
        ? literalsOf(unwrapExpression(property.initializer))
        : []);
    return [value, ...wrapped];
  }
  return ts.isArrayLiteralExpression(value)
    ? value.elements.flatMap((element) => literalsOf(unwrapExpression(element)))
    : [];
}

/** `prisma.$queryRaw` written as a tagged template, and `db.execute(sql\`...\`)`. */
export function readTaggedSql(node: ts.TaggedTemplateExpression): Access | undefined {
  const tag = unwrapExpression(node.tag);
  if (!ts.isPropertyAccessExpression(tag)) return undefined;
  return rawAccess(tag.name.text);
}

function rawAccess(operation: string): Access | undefined {
  if (operation === "$queryRaw" || operation === "$queryRawUnsafe") {
    return { model: RAW_SQL, operation, access: "read" };
  }
  if (operation === "$executeRaw" || operation === "$executeRawUnsafe") {
    return { model: RAW_SQL, operation, access: "write" };
  }
  return undefined;
}

function prismaAccess(
  call: ts.CallExpression,
  operation: string,
  target: ts.Expression,
  models: DataModels
): Access | undefined {
  if (!ts.isPropertyAccessExpression(target)) return undefined;
  const model = models.prisma.get(target.name.text);
  const read = PRISMA_READ.has(operation);
  if (!model || (!read && !PRISMA_WRITE.has(operation))) return undefined;

  const [first] = call.arguments;
  const options = first ? unwrapExpression(first) : undefined;
  const looksLikeClient = PRISMA_RECEIVER.test(target.expression.getText());
  const looksLikeQuery = options !== undefined
    && ts.isObjectLiteralExpression(options)
    && options.properties.some((property) =>
      property.name !== undefined && PRISMA_ARGUMENTS.has(propertyKeyName(property.name) ?? ""));
  if (!looksLikeClient && !looksLikeQuery) return undefined;

  return {
    model,
    operation,
    access: read ? "read" : "write",
    ...(operation.startsWith("create") ? {} : prismaFilter(options))
  };
}

/** An empty `filter` states that the query has no `where`. */
function prismaFilter(options: ts.Expression | undefined): Filter {
  if (!options) return { filter: [] };
  if (!ts.isObjectLiteralExpression(options)) return { dynamicFilter: true };

  for (const property of options.properties) {
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === "where") {
      return { dynamicFilter: true };
    }
    if (ts.isPropertyAssignment(property) && propertyKeyName(property.name) === "where") {
      const where = readWhere(property.initializer);
      return where.filter || where.dynamicFilter ? where : { filter: [] };
    }
  }
  return options.properties.some(ts.isSpreadAssignment) ? { dynamicFilter: true } : { filter: [] };
}

function drizzleAccess(
  call: ts.CallExpression,
  operation: string,
  target: ts.Expression,
  models: DataModels,
  program: SourceProgram
): Access | undefined {
  if (models.drizzle.size === 0) return undefined;

  // db.query.users.findMany({ where: ... })
  if (
    /^find(?:Many|First)$/.test(operation)
    && ts.isPropertyAccessExpression(target)
    && ts.isPropertyAccessExpression(target.expression)
    && target.expression.name.text === "query"
    && models.drizzle.has(target.name.text)
  ) {
    return { model: target.name.text, operation, access: "read", ...queryApiFilter(call.arguments[0]) };
  }

  const [first] = call.arguments;
  const table = first ? tableName(unwrapExpression(first), models, program) : undefined;
  if (!table) return undefined;

  if (operation === "insert") return { model: table, operation, access: "write" };
  if (operation === "update" || operation === "delete") {
    return { model: table, operation, access: "write", ...chainFilter(call) };
  }
  if (operation === "from" || /Join$/.test(operation)) {
    return { model: table, operation: "select", access: "read", ...chainFilter(call) };
  }
  return undefined;
}

/** The table a name refers to: a known table variable, reached directly or through an import. */
function tableName(node: ts.Expression, models: DataModels, program: SourceProgram): string | undefined {
  const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
  if (!name) return undefined;
  let symbol = program.checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = program.checker.getAliasedSymbol(symbol);
  for (const declaration of symbol?.declarations ?? []) {
    for (const [table, declarations] of models.drizzle) {
      if (declarations.includes(declaration)) return table;
    }
  }
  return undefined;
}

/** Columns used by the `.where(...)` of the query chain this call belongs to. */
function chainFilter(call: ts.CallExpression): Filter {
  let top: ts.Node = call;
  const wheres: ts.CallExpression[] = [];
  const visitCall = (node: ts.CallExpression) => {
    if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "where") wheres.push(node);
  };
  while (
    ts.isPropertyAccessExpression(top.parent)
    && ts.isCallExpression(top.parent.parent)
    && top.parent.parent.expression === top.parent
  ) {
    top = top.parent.parent;
    visitCall(top as ts.CallExpression);
  }

  if (wheres.length === 0) return {};
  const columns = new Set<string>();
  let dynamic = false;
  for (const where of wheres) {
    const [condition] = where.arguments;
    if (!condition) continue;
    const before = columns.size;
    collectColumns(condition, columns);
    if (columns.size === before) dynamic = true;
  }
  return {
    ...(columns.size > 0 ? { filter: [...columns] } : {}),
    ...(dynamic ? { dynamicFilter: true } : {})
  };
}

function queryApiFilter(options: ts.Expression | undefined): Filter {
  const node = options ? unwrapExpression(options) : undefined;
  if (!node || !ts.isObjectLiteralExpression(node)) return node ? { dynamicFilter: true } : {};
  for (const property of node.properties) {
    if (ts.isPropertyAssignment(property) && propertyKeyName(property.name) === "where") {
      const columns = new Set<string>();
      collectColumns(property.initializer, columns);
      return columns.size > 0 ? { filter: [...columns] } : { dynamicFilter: true };
    }
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === "where") return { dynamicFilter: true };
  }
  return {};
}

/** First argument of each comparison: `eq(users.id, id)` names the column `id`. */
function collectColumns(condition: ts.Node, columns: Set<string>): void {
  walk(condition, (node) => {
    if (!ts.isCallExpression(node)) return;
    const [column] = node.arguments;
    if (column && ts.isPropertyAccessExpression(column) && ts.isIdentifier(column.expression)) {
      columns.add(column.name.text);
    }
  });
}

/** `this.users.findOne()` where `users: Repository<User>` or `@InjectRepository(User)`. */
function repositoryAccess(
  call: ts.CallExpression,
  operation: string,
  target: ts.Expression,
  program: SourceProgram
): Access | undefined {
  const read = REPOSITORY_READ.test(operation);
  if (!read && !REPOSITORY_WRITE.test(operation)) return undefined;
  if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) return undefined;

  const declaration = program.checker.getSymbolAtLocation(target.name)?.declarations?.[0];
  const entity = declaration?.getText().match(/(?:Repository<\s*|InjectRepository\(\s*)(\w+)/)?.[1];
  if (!entity) return undefined;

  return { model: entity, operation, access: read ? "read" : "write", ...repositoryFilter(operation, call.arguments[0]) };
}

// Methods whose first argument says which rows are meant.
const REPOSITORY_CRITERIA = /^(?:find|findOne|findOneOrFail|count|exists|findAndCount|delete|softDelete|restore|update|increment|decrement)$|By(?:OrFail)?$/;
const FIND_OPTIONS = new Set(["where", "relations", "select", "order", "take", "skip", "cache", "join", "withDeleted", "lock"]);

function repositoryFilter(operation: string, first: ts.Expression | undefined): Filter {
  if (!first || !REPOSITORY_CRITERIA.test(operation)) return {};
  const argument = unwrapExpression(first);
  if (!ts.isObjectLiteralExpression(argument)) return { dynamicFilter: true };

  const where = argument.properties.find((property): property is ts.PropertyAssignment =>
    ts.isPropertyAssignment(property) && propertyKeyName(property.name) === "where");
  if (where) return readWhere(where.initializer);
  const isOptions = argument.properties.every((property) =>
    property.name !== undefined && FIND_OPTIONS.has(propertyKeyName(property.name) ?? ""));
  return isOptions ? {} : readWhere(argument);
}

const SUPABASE_VERBS: Record<string, "read" | "write" | undefined> = {
  select: "read", insert: "write", update: "write", upsert: "write", delete: "write"
};
const SUPABASE_FILTERS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "in", "is", "like", "ilike", "contains", "filter"]);

/** `supabase.from("notes").select().eq("user_id", id)` */
function supabaseAccess(call: ts.CallExpression, operation: string, target: ts.Expression): Access | undefined {
  const access = SUPABASE_VERBS[operation];
  if (!access || !ts.isCallExpression(target)) return undefined;
  const from = unwrapExpression(target.expression);
  if (!ts.isPropertyAccessExpression(from) || from.name.text !== "from") return undefined;
  const table = stringValue(target.arguments[0]);
  if (table === undefined || !/supabase|sb|client/i.test(from.expression.getText())) return undefined;

  const columns = new Set<string>();
  let current: ts.Node = call;
  while (
    ts.isPropertyAccessExpression(current.parent)
    && ts.isCallExpression(current.parent.parent)
  ) {
    const method = current.parent.name.text;
    current = current.parent.parent;
    const column = stringValue((current as ts.CallExpression).arguments[0]);
    if (SUPABASE_FILTERS.has(method) && column !== undefined) columns.add(column);
  }
  return { model: table, operation, access, ...(columns.size > 0 ? { filter: [...columns] } : {}) };
}
