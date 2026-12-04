import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { areaKeys, assignAreas } from "../src/analyzers/operations/areas.js";
import type { DataAccess, Operation, OperationKind, OperationMap } from "../src/analyzers/operations/index.js";
import { summarizeAreas } from "../src/analyzers/operations/query.js";
import type { ProjectMap } from "../src/analyzers/pipeline/projectMap.js";
import { writeAreaFiles } from "../src/cache/areaFiles.js";

function make(
  kind: OperationKind,
  path: string,
  options: Partial<Operation> = {}
): Operation {
  const method = options.method ?? (kind === "endpoint" ? "GET" : undefined);
  return {
    id: `${method ?? (kind === "page" ? "PAGE" : "action")} ${path}`,
    kind,
    ...(method ? { method } : {}),
    path,
    file: "src/server.ts",
    wrappers: [],
    guards: [],
    calls: [],
    data: [],
    errors: [],
    callers: [],
    screens: [],
    gaps: [],
    ...options
  };
}

const endpoint = (path: string, options?: Partial<Operation>) => make("endpoint", path, options);
const keys = (path: string) => areaKeys(endpoint(path));
const grouped = (operations: Operation[]) => {
  assignAreas(operations);
  return operations.map((operation) => operation.area);
};
const write = (model: string): DataAccess => ({ model, operation: "create", access: "write", file: "src/server.ts", line: 1 });
const read = (model: string): DataAccess => ({ model, operation: "findMany", access: "read", file: "src/server.ts", line: 2 });

test("area words come from the fixed segments of a path", () => {
  assert.deepEqual(keys("/api/v2/users/:id/posts"), ["users", "posts"]);
  assert.deepEqual(keys("/(marketing)/blog/[...slug]"), ["blog"]);
  assert.deepEqual(keys("/t/:teamUrl/documents/{id}"), ["documents"]);
  assert.deepEqual(keys("/posts/$postId/edit"), ["posts", "edit"]);
  assert.deepEqual(keys("/sitemap.xml"), ["sitemap"]);
  assert.deepEqual(keys("/app.example.com/links"), ["app.example.com", "links"]);
  assert.deepEqual(keys("/discounts?/create"), ["discounts"]);
  assert.deepEqual(keys("/api/[id]"), []);
});

test("procedures group by router and server actions by folder", () => {
  assert.deepEqual(areaKeys(make("procedure", "/trpc/workspace.member.invite")), ["workspace", "member"]);
  assert.deepEqual(areaKeys(make("procedure", "/trpc/health")), []);

  const action = (file: string) => areaKeys(make("action", "save", { file }));
  assert.deepEqual(action("apps/web/lib/actions/partners/approve.ts"), ["partners"]);
  assert.deepEqual(action("apps/web/lib/actions/approve.ts"), ["actions"]);
  assert.deepEqual(action("src/app/dashboard/settings/_actions/save.ts"), ["dashboard", "settings"]);
  assert.deepEqual(action("src/features/billing/actions.ts"), ["billing"]);
  assert.deepEqual(action("app/(auth)/actions.ts"), ["auth"]);
  assert.deepEqual(action("actions.ts"), ["actions"]);
  // A form action has a URL, so it groups with its page.
  assert.deepEqual(areaKeys(make("action", "/products?/create", { method: "POST" })), ["products"]);
});

test("spellings of one word share an area, single operations go to other", () => {
  assert.deepEqual(grouped([
    endpoint("/api/snippets"),
    endpoint("/snippets/:id"),
    endpoint("/snippet/new"),
    make("procedure", "/trpc/apiToken.create"),
    endpoint("/api-tokens"),
    endpoint("/api-tokens/:id"),
    endpoint("/health"),
    endpoint("/")
  ]), ["snippets", "snippets", "snippets", "api-tokens", "api-tokens", "api-tokens", "other", "other"]);
});

test("a large area is split by the next word, and small parts stay in it", () => {
  const many = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => endpoint(`${prefix}/:p${index}`));
  const operations = [
    ...many("/teams/members", 20),
    ...many("/teams/billing", 4),
    ...many("/teams/logo", 2),
    ...many("/teams", 1)
  ];
  const areas = grouped(operations);
  const count = (name: string) => areas.filter((area) => area === name).length;

  assert.equal(count("teams/members"), 20);
  assert.equal(count("teams/billing"), 4);
  assert.equal(count("teams"), 3);
  assert.deepEqual(grouped(many("/teams/members", 25)), Array(25).fill("teams"));
});

test("grouping does not depend on the order operations arrive in", () => {
  const paths = ["/user", "/users/:id", "/users", "/a", "/b/c", "/b"];
  const areaOf = (list: string[]) => {
    const operations = list.map((path) => endpoint(path));
    assignAreas(operations);
    return Object.fromEntries(operations.map((operation) => [operation.path, operation.area]));
  };
  assert.deepEqual(areaOf([...paths].reverse()), areaOf(paths));
});

test("area files list each operation once and count shared helper writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "devmap-areas-"));
  const helper = { name: "audit", file: "src/audit.ts" };
  const operations = [
    endpoint("/posts", {
      file: "src/api/posts/route.ts",
      line: 3,
      guards: [{ name: "requireUser", errors: ["401"], line: 4 }],
      data: [write("Post"), read("Post"), read("User")],
      calls: [helper],
      area: "posts"
    }),
    endpoint("/posts/:id", { file: "src/api/posts/item.ts", gaps: ["stopped 6 calls deep"], area: "posts" }),
    make("action", "publish", { id: "action publish (src/api/actions.ts)", file: "src/api/actions.ts", area: "con" }),
    endpoint("/a", { area: "teams/members" }),
    endpoint("/b", { area: "teams-members" })
  ];
  const operationsMap: OperationMap = {
    operations,
    shared: [{ ...helper, usedBy: 5, data: [write("AuditLog")] }],
    notes: ["src/middleware.ts runs before matching requests; its checks are not in the cards."]
  };
  const snapshot = { operations: operationsMap } as unknown as ProjectMap;

  try {
    await mkdir(join(root, ".devmap", "areas"), { recursive: true });
    await writeFile(join(root, ".devmap", "areas", "gone.md"), "old\n", "utf8");
    const written = await writeAreaFiles(root, snapshot);

    // Reserved Windows names and names that slug alike still get their own file.
    assert.deepEqual(written.map(({ area, file }) => `${area.name} ${file}`), [
      "posts .devmap/areas/posts.md",
      "con .devmap/areas/con-area.md",
      "teams-members .devmap/areas/teams-members.md",
      "teams/members .devmap/areas/teams-members-2.md"
    ]);
    assert.deepEqual((await readdir(join(root, ".devmap", "areas"))).sort(), [
      "con-area.md", "posts.md", "teams-members-2.md", "teams-members.md"
    ]);
    assert.equal(await readFile(join(root, ".devmap", "areas", "posts.md"), "utf8"), [
      "# posts: 2 operations",
      "writes: AuditLog, Post",
      "shared helper audit writes AuditLog (not repeated on each line)",
      "files are under src/api/posts/",
      "",
      "- GET /posts | route.ts:3 | access requireUser | writes Post | reads User",
      "- GET /posts/:id | item.ts | no check found | partial",
      "",
      'Details: devmap trace "<first column>" (MCP: devmap_trace).',
      '"no check found" does not mean public.',
      '"partial" means something was not followed; the trace says what.',
      "Project-wide checks are not shown here: see operations.notes in .devmap/index.json.",
      ""
    ].join("\n"));
    assert.match(await readFile(join(root, ".devmap", "areas", "con-area.md"), "utf8"), /^- action publish \| actions\.ts \| /m);

    // A snapshot without a map leaves no area file behind.
    assert.deepEqual(await writeAreaFiles(root, {} as ProjectMap), []);
    assert.deepEqual(await readdir(join(root, ".devmap", "areas")), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("operations from an older snapshot have no areas", () => {
  assert.deepEqual(summarizeAreas({ operations: [endpoint("/a")], shared: [], notes: [] }), []);
});

test("a helper written with arguments still counts for the areas that use it", () => {
  const helper = { name: "withWorkspace", file: "src/auth.ts" };
  const guarded = endpoint("/links", {
    area: "links",
    guards: [{ name: 'withWorkspace({ permissions: ["links.read"] })', file: helper.file, errors: [] }]
  });
  const wrapped = endpoint("/tags", { area: "tags", wrappers: ["withWorkspace"] });
  const other = endpoint("/tokens", { area: "tokens", guards: [{ name: "withWorkspaceLegacy", file: helper.file, errors: [] }] });
  const areas = summarizeAreas({
    operations: [guarded, wrapped, other],
    shared: [{ ...helper, usedBy: 3, data: [write("Token")] }],
    notes: []
  });
  assert.deepEqual(areas.map((area) => [area.name, area.writes]), [
    ["links", ["Token"]], ["tags", ["Token"]], ["tokens", []]
  ]);
});

test("a linked areas folder is replaced, not written through", async () => {
  const root = await mkdtemp(join(tmpdir(), "devmap-areas-link-"));
  const outside = await mkdtemp(join(tmpdir(), "devmap-areas-outside-"));
  try {
    await writeFile(join(outside, "notes.md"), "keep\n", "utf8");
    await mkdir(join(root, ".devmap"), { recursive: true });
    await symlink(outside, join(root, ".devmap", "areas"));
    const snapshot = { operations: { operations: [endpoint("/a", { area: "a" })], shared: [], notes: [] } } as unknown as ProjectMap;

    await writeAreaFiles(root, snapshot);
    assert.deepEqual(await readdir(outside), ["notes.md"]);
    assert.deepEqual(await readdir(join(root, ".devmap", "areas")), ["a.md"]);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
