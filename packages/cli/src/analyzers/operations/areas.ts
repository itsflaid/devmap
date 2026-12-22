import { compareText } from "../../utils/compare.js";
import type { Operation } from "./types.js";

/**
 * Areas group operations by what their URL, router or folder already says. Each
 * operation is in exactly one area, and names are spelled as the code spells them.
 */

export const OTHER_AREA = "other";
/** Operations whose path has no fixed segment, such as `/` or `/[slug]`. */
export const ROOT_AREA = "root";
const ACTIONS_AREA = "actions";
const COMMANDS_AREA = "commands";
const EXPORTS_AREA = "exports";

// An area larger than this is split by the next segment, into parts of at least `SPLIT_MINIMUM`.
const AREA_LIMIT = 25;
const SPLIT_MINIMUM = 3;
const AREA_MINIMUM = 2;
const SITE_LIMIT = 12;

const TRANSPORT_SEGMENT = /^(?:api|trpc|rest|v\d+)$/i;
const DYNAMIC_SEGMENT = /[:[\]{}*]|^\$/;
const ROUTE_GROUP = /^\((.*)\)$/;
// `/sitemap.xml` is about the sitemap; `/app.example.com` keeps its dots.
const FILE_EXTENSION = /\.(?:xml|txt|json|webmanifest|html|css|js|ico|png|jpg|svg|pdf|csv|rss|md)$/i;
// Folders that say where code is kept, not what it is about.
const SOURCE_ROOTS = new Set(["src", "app", "lib", "server"]);
const CONTAINER_FOLDERS = new Set([
  "actions", "action", "features", "modules", "domains", "components", "utils", "lib"
]);
const WORKSPACE_ROOTS = new Set(["apps", "packages"]);

export function assignAreas(operations: Operation[]): void {
  const items = operations.map((operation) => ({ operation, keys: areaKeys(operation) }));
  const top = groupBy(items, 0);
  const other: Item[] = [];
  // A small site has one page per address; folding them all into `other` would say nothing.
  const onePerPage = top.length <= SITE_LIMIT
    && top.every((group) => group.items.length < AREA_MINIMUM)
    && operations.filter((operation) => operation.kind === "page").length > 1;

  for (const group of top) {
    if (group.items.length < AREA_MINIMUM && !onePerPage) other.push(...group.items);
    else split(group.name, group.items, 1);
  }
  for (const { operation } of other) operation.area = OTHER_AREA;
}

type Item = { operation: Operation; keys: string[] };

function split(name: string, items: Item[], depth: number): void {
  let rest = items;
  if (items.length > AREA_LIMIT && name !== OTHER_AREA) {
    const parts = groupBy(items.filter((item) => item.keys.length > depth), depth)
      .filter((part) => part.items.length >= SPLIT_MINIMUM);
    for (const part of parts) split(`${name}/${part.name}`, part.items, depth + 1);
    const moved = new Set(parts.flatMap((part) => part.items));
    rest = items.filter((item) => !moved.has(item));
  }
  for (const { operation } of rest) operation.area = name;
}

/** `snippets` and `snippet`, or `api-tokens` and `apiToken`, are one group. */
function groupBy(items: Item[], depth: number): Array<{ name: string; items: Item[] }> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = mergeKey(item.keys[depth] ?? ROOT_AREA);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()].map((group) => ({
    name: commonest(group.map((item) => item.keys[depth] ?? ROOT_AREA)),
    items: group
  }));
}

/** Only for comparing: it may cut words in ways nobody should read. */
function mergeKey(segment: string): string {
  return segment.toLowerCase()
    .replace(/(?<=.)[-_]/g, "")
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "");
}

function commonest(spellings: string[]): string {
  const counts = new Map<string, number>();
  for (const spelling of spellings) counts.set(spelling, (counts.get(spelling) ?? 0) + 1);
  return [...counts].sort(([left, leftCount], [right, rightCount]) =>
    rightCount - leftCount || left.length - right.length || compareText(left, right))[0][0];
}

/** The words an operation can be grouped by, outermost first. */
export function areaKeys(operation: Operation): string[] {
  if (operation.kind === "procedure") {
    // `/trpc/workspace.member.invite` belongs to the `workspace` router.
    return operation.path.replace(/^\/?(?:api\/)?trpc\//, "").split(".").slice(0, -1);
  }
  // A server action is named, not addressed.
  if (operation.kind === "action" && !operation.method) return folderKeys(operation.file);
  // `config model` belongs with `config`; a lone command belongs with the other commands.
  if (operation.kind === "command") {
    const words = operation.path.split(" ");
    return words.length > 1 ? [words[0]] : [COMMANDS_AREA];
  }
  if (operation.kind === "export") {
    const keys = folderKeys(operation.file, "");
    if (keys[0] !== "") return keys;
    // `packages/a/src/index.ts` has no folder inside the package, so the package names it.
    const [root, name] = operation.file.split("/");
    return [WORKSPACE_ROOTS.has(root) && name ? name : EXPORTS_AREA];
  }
  return pathKeys(operation.path);
}

function pathKeys(path: string): string[] {
  const segments = path.split("?")[0].split("/").filter(Boolean);
  const keys: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (DYNAMIC_SEGMENT.test(segment) || ROUTE_GROUP.test(segment) || TRANSPORT_SEGMENT.test(segment)) continue;
    // `/t/:team/documents`: a one or two letter prefix only introduces its parameter.
    const next = segments[index + 1];
    if (keys.length === 0 && segment.length <= 2 && next !== undefined && DYNAMIC_SEGMENT.test(next)) continue;
    const name = segment.replace(FILE_EXTENSION, "");
    if (name) keys.push(name);
  }
  return keys;
}

function folderKeys(file: string, fallback = ACTIONS_AREA): string[] {
  let folders = file.split("/").slice(0, -1);
  if (folders.length > 1 && WORKSPACE_ROOTS.has(folders[0])) folders = folders.slice(2);
  const root = folders.reduce((last, folder, index) => SOURCE_ROOTS.has(folder) ? index : last, -1);
  const inside = folders.slice(root + 1)
    .filter((folder) => !CONTAINER_FOLDERS.has(folder.replace(/^_/, "")) && !DYNAMIC_SEGMENT.test(folder));
  const named = inside.filter((folder) => !ROUTE_GROUP.test(folder) && !TRANSPORT_SEGMENT.test(folder));
  if (named.length > 0) return named;
  // `app/(auth)/actions.ts` has only its route group to go by.
  const group = inside.map((folder) => ROUTE_GROUP.exec(folder)?.[1]).find(Boolean);
  return [group ?? fallback];
}
