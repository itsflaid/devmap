import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { matchRoute } from "../src/analyzers/operations/clientCalls.js";
import { lacksCheck, type DataAccess, type Operation, type OperationMap } from "../src/analyzers/operations/index.js";
import { findOperations } from "../src/analyzers/operations/query.js";
import { createProjectMap, type ProjectMap } from "../src/analyzers/pipeline/projectMap.js";
import { writeAgentNavigationFiles } from "../src/cache/agentNavigation.js";
import { runMap } from "../src/commands/map.js";
import { buildOverview } from "../src/mcp/queries.js";
import { buildOnboardingMarkdown } from "../src/commands/onboarding.js";
import { buildOnboardingModel } from "../src/onboarding/modelBuilder.js";
import { runData, runTrace } from "../src/commands/trace.js";
import { DevmapError } from "../src/utils/errors.js";

async function withMap(
  files: Record<string, string>,
  run: (map: ProjectMap, operations: OperationMap, root: string) => Promise<void> | void
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "devmap-ops-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    const map = await createProjectMap(root);
    assert.ok(map.operations, `operations missing: ${map.warnings?.join(" ")}`);
    await run(map, map.operations, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const lines = (...value: string[]) => `${value.join("\n")}\n`;
const pkg = (dependencies: Record<string, string>) => JSON.stringify({ name: "app", dependencies });

function operation(map: OperationMap, id: string): Operation {
  const found = map.operations.find((candidate) => candidate.id === id);
  assert.ok(found, `no operation ${id}; have ${map.operations.map((candidate) => candidate.id).join(" | ")}`);
  return found;
}

const access = (data: DataAccess[]) =>
  data.map((item) => `${item.model}.${item.operation}${item.filter ? ` [${item.filter.join(",")}]` : ""}`);
const guards = (value: Operation) => value.guards.map((guard) => `${guard.name} ${guard.errors.join(",")}`.trim());

const nextApp: Record<string, string> = {
  "package.json": pkg({ next: "16.0.0", react: "19.0.0", "@prisma/client": "6.0.0", "next-auth": "5.0.0" }),
  "next.config.mjs": "export default {};\n",
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
  "prisma/schema.prisma": lines(
    "model User {", "  id Int @id", "  posts Post[]", "}",
    "model Post {", "  id Int @id", "  title String", "  authorId Int",
    "  author User @relation(fields: [authorId], references: [id])", "}"
  ),
  "src/lib/prisma.ts": lines('import { PrismaClient } from "@prisma/client";', "export const prisma = new PrismaClient();"),
  "src/lib/auth.ts": lines('import NextAuth from "next-auth";', "export const { handlers, auth } = NextAuth({ providers: [] });"),
  "src/lib/errors.ts": lines(
    "export function jsonError(status: number, message: string) {",
    "  return Response.json({ message }, { status });",
    "}"
  ),
  "src/lib/guard.ts": lines(
    'import { auth } from "@/lib/auth";',
    'import { jsonError } from "./errors";',
    "export async function requireUser() {",
    "  const session = await auth();",
    '  if (!session?.user) return { error: jsonError(401, "no"), id: 0 };',
    "  return { id: 1 };",
    "}"
  ),
  "src/app/api/posts/[id]/route.ts": lines(
    'import { prisma } from "@/lib/prisma";',
    'import { requireUser } from "@/lib/guard";',
    'import { jsonError } from "@/lib/errors";',
    "export async function GET(_request: Request, id: string) {",
    "  const user = await requireUser();",
    "  if (user.error) return user.error;",
    "  const post = await prisma.post.findFirst({ where: { id: Number(id), authorId: user.id } });",
    '  if (!post) return jsonError(404, "missing");',
    "  return Response.json(post);",
    "}",
    "export async function DELETE(_request: Request, id: string) {",
    "  await prisma.post.delete({ where: { id: Number(id) } });",
    "  return new Response();",
    "}"
  ),
  "src/app/api/legacy/route.ts": 'export * from "../posts/[id]/route";\n',
  "src/app/api/auth/[...nextauth]/route.ts": lines(
    'import { handlers } from "@/lib/auth";',
    "export const { GET, POST } = handlers;"
  ),
  "src/app/actions.ts": lines(
    '"use server";',
    'import { prisma } from "@/lib/prisma";',
    'import { requireUser } from "@/lib/guard";',
    "export async function createPost(title: string) {",
    "  const user = await requireUser();",
    "  await prisma.post.create({ data: { title, authorId: user.id } });",
    "}"
  ),
  "src/components/DeleteButton.tsx": lines(
    '"use client";',
    "export function DeleteButton({ id }: { id: number }) {",
    '  return <button onClick={() => fetch(`/api/posts/${id}`, { method: "DELETE" })}>x</button>;',
    "}"
  ),
  "src/components/NewPost.tsx": lines(
    '"use client";',
    'import { createPost } from "@/app/actions";',
    "export function NewPost() {",
    '  return <form action={() => createPost("a")} />;',
    "}"
  ),
  "src/app/(dash)/layout.tsx": lines(
    'import { redirect } from "next/navigation";',
    'import { auth } from "@/lib/auth";',
    "export default async function Layout({ children }: { children: unknown }) {",
    "  const session = await auth();",
    '  if (!session) redirect("/login");',
    "  return <main>{children}</main>;",
    "}"
  ),
  "src/app/(dash)/posts/page.tsx": lines(
    'import { prisma } from "@/lib/prisma";',
    'import { DeleteButton } from "@/components/DeleteButton";',
    'import { NewPost } from "@/components/NewPost";',
    "export default async function Page() {",
    "  const posts = await prisma.post.findMany();",
    "  return <>{posts.map((post) => <DeleteButton key={post.id} id={post.id} />)}<NewPost /></>;",
    "}"
  ),
  "src/middleware.ts": lines(
    'import type { NextRequest } from "next/server";',
    "export function middleware(_request: NextRequest) {}",
    'export const config = { matcher: ["/api/:path*"] };'
  )
};

test("Next.js: guards, filter keys, errors, callers and screens", async () => {
  await withMap(nextApp, (_map, operations) => {
    const read = operation(operations, "GET /api/posts/[id]");
    assert.equal(read.file, "src/app/api/posts/[id]/route.ts");
    assert.equal(read.line, 4);
    assert.deepEqual(guards(read), ["requireUser 401"]);
    assert.deepEqual(access(read.data), ["Post.findFirst [id,authorId]"]);
    assert.deepEqual(read.errors, ["401", "404"]);
    assert.deepEqual(read.gaps, []);

    const remove = operation(operations, "DELETE /api/posts/[id]");
    assert.deepEqual(remove.guards, []);
    assert.deepEqual(access(remove.data), ["Post.delete [id]"]);
    assert.deepEqual(remove.callers, ["src/components/DeleteButton.tsx"]);
    assert.deepEqual(remove.screens, ["/posts"]);

    const action = operation(operations, "action createPost (src/app/actions.ts)");
    assert.deepEqual(guards(action), ["requireUser 401"]);
    assert.deepEqual(access(action.data), ["Post.create"]);
    assert.deepEqual(action.callers, ["src/components/NewPost.tsx"]);

    const page = operation(operations, "PAGE /posts");
    assert.deepEqual(guards(page), ["layout (dash) redirect"]);
    assert.deepEqual(access(page.data), ["Post.findMany []"]);
    assert.deepEqual(page.uses, ["action createPost (src/app/actions.ts)", "DELETE /api/posts/[id]"]);
  });
});

test("operations carry their area, the files read and the lines of calls and checks", async () => {
  await withMap(nextApp, (_map, operations) => {
    const read = operation(operations, "GET /api/posts/[id]");
    assert.equal(read.area, "posts");
    assert.deepEqual(read.files, ["src/app/api/posts/[id]/route.ts", "src/lib/errors.ts", "src/lib/guard.ts"]);
    assert.deepEqual(read.guards.map((guard) => [guard.name, guard.line]), [["requireUser", 5]]);
    assert.deepEqual(read.calls.map((call) => [call.name, call.line]), [["requireUser", 5], ["jsonError", 8]]);

    // The layout checks in its own file, so the page has no line to point at.
    const page = operation(operations, "PAGE /posts");
    assert.deepEqual(page.guards.map((guard) => [guard.name, guard.line]), [["layout (dash)", undefined]]);
    assert.ok(page.files!.some((file) => file.endsWith("layout.tsx")), page.files!.join(", "));
  });
});

test("lines point at the handler's own checks, not at wrappers", async () => {
  await withMap({
    "package.json": pkg({ express: "5.0.0" }),
    "src/providers.ts": lines(
      "export class Provider { url() { return '/'; } }",
      "export const first = new Provider();",
      "export const second = new Provider();"
    ),
    "src/auth.ts": lines(
      "export const requireAuth = (req: any, res: any, next: any) => {",
      "  if (!req.user) return res.status(401).end();",
      "  next();",
      "};"
    ),
    "src/app.ts": lines(
      'import express from "express";',
      'import { requireAuth } from "./auth";',
      'import { first, second } from "./providers";',
      "const app = express();",
      'app.get("/link", requireAuth, (req: any, res: any) => {',
      "  if (!req.query.id) {",
      "    return res.status(403).end();",
      "  }",
      "  res.json([first.url(), second.url()]);",
      "});"
    )
  }, (_map, operations) => {
    const link = operation(operations, "GET /link");
    assert.deepEqual(link.guards.map((guard) => [guard.name, guard.line]), [
      ["requireAuth", undefined], ["check in handler", 7]
    ]);
    // Two objects sharing a method are two calls.
    assert.deepEqual(link.calls.map((call) => [call.name, call.line]), [["first.url", 9], ["second.url", 9]]);
    assert.deepEqual(link.files, ["src/app.ts", "src/auth.ts", "src/providers.ts"]);
  });
});

test("Next.js: re-exported and package handlers, and project notes", async () => {
  await withMap(nextApp, (_map, operations) => {
    assert.deepEqual(access(operation(operations, "DELETE /api/legacy").data), ["Post.delete [id]"]);
    assert.deepEqual(operation(operations, "POST /api/auth/[...nextauth]").gaps, [
      'handled by NextAuth from the package "next-auth"'
    ]);
    assert.deepEqual(operations.notes, [
      "src/middleware.ts runs before matching requests; its checks are not in the cards."
    ]);
  });
});

test("screens follow calls the browser makes, not server code, path checks or barrel neighbours", async () => {
  const files = {
    "package.json": pkg({ next: "16.0.0", react: "19.0.0", "next-auth": "5.0.0" }),
    "next.config.mjs": "export default {};\n",
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    "src/app/api/jobs/route.ts": "export async function POST() { return new Response(); }\n",
    "src/app/api/likes/route.ts": "export async function POST() { return new Response(); }\n",
    "src/app/api/shares/route.ts": "export async function POST() { return new Response(); }\n",
    "src/lib/jobs.ts": lines(
      'export const startJob = () => fetch(`${process.env.URL}/api/jobs`, { method: "POST" });',
      'export const isLikes = (path: string) => path.startsWith("/api/likes") || path === "/api/shares";'
    ),
    "src/lib/session.ts": lines(
      'import { getServerSession } from "next-auth";',
      'import { startJob } from "./jobs";',
      "export async function getSession() {",
      "  const session = await getServerSession();",
      "  if (!session) await startJob();",
      "  return session;",
      "}"
    ),
    "src/ui/LikeButton.tsx": lines(
      '"use client";',
      "export function LikeButton() {",
      '  return <button onClick={() => fetch("/api/likes", { method: "POST" })}>like</button>;',
      "}"
    ),
    "src/ui/ShareButton.tsx": lines(
      '"use client";',
      "export function ShareButton() {",
      '  return <button onClick={() => fetch("/api/shares", { method: "POST" })}>share</button>;',
      "}"
    ),
    "src/ui/index.ts": lines('export * from "./LikeButton";', 'export * from "./ShareButton";'),
    "src/lib/oauth.ts": 'export const provider = { callback: `${process.env.URL}/api/likes`, name: "x" };\n',
    "src/app/api/avatar/[id]/route.ts": "export async function GET() { return new Response(); }\n",
    "src/lib/avatar.ts": "export const avatarUrl = (id: string) => `${process.env.URL}/api/avatar/${id}`;\n",
    "src/lib/paths.ts": 'export type Paths = { "/api/shares": { post: string } };\n',
    "src/ui/Provider.tsx": lines(
      '"use client";',
      'import { provider } from "@/lib/oauth";',
      'import { avatarUrl } from "@/lib/avatar";',
      "export function Provider() {",
      '  return <img alt={provider.name} src={avatarUrl("1")} />;',
      "}"
    ),
    "src/app/about/page.tsx": lines(
      'import { Provider } from "@/ui/Provider";',
      "export default function Page() {",
      "  return <Provider />;",
      "}"
    ),
    "src/app/feed/page.tsx": lines(
      'import { getSession } from "@/lib/session";',
      'import { LikeButton } from "@/ui";',
      "export default async function Page() {",
      "  await getSession();",
      "  return <LikeButton />;",
      "}"
    )
  };

  await withMap(files, (_map, operations) => {
    const job = operation(operations, "POST /api/jobs");
    assert.deepEqual(job.callers, ["src/lib/jobs.ts"]);
    assert.deepEqual(job.screens, []);

    const like = operation(operations, "POST /api/likes");
    // The OAuth config only writes the address down, so `/about` does not call it.
    assert.deepEqual(like.callers, ["src/lib/oauth.ts", "src/ui/LikeButton.tsx"]);
    assert.deepEqual(like.screens, ["/feed"]);

    // A function that builds the address is used where it is imported.
    assert.deepEqual(operation(operations, "GET /api/avatar/[id]").screens, ["/about"]);

    const share = operation(operations, "POST /api/shares");
    assert.deepEqual(share.callers, ["src/ui/ShareButton.tsx"]);
    assert.deepEqual(share.screens, []);

    const page = operation(operations, "PAGE /feed");
    assert.deepEqual(page.uses, ["POST /api/likes"]);
    assert.deepEqual(page.guards.map((guard) => `${guard.name} ${guard.file}`), ["getSession src/lib/session.ts"]);
  });
});

test("the same project always gives the same operation map", async () => {
  await withMap(nextApp, async (_map, operations, root) => {
    const again = await createProjectMap(root);
    assert.deepEqual(again.operations, operations);
  });
});

test("trace and data answer from the snapshot", async () => {
  await withMap(nextApp, async (map) => {
    const loaded = { snapshot: map, stale: false };

    const listed = await runTrace(undefined, { loaded });
    assert.equal(listed.total, map.operations!.operations.length);
    assert.match(listed.text, /GET \/api\/posts\/\[id\]/);

    const traced = await runTrace("/api/posts/:id", { loaded });
    assert.deepEqual(traced.ids, ["DELETE /api/posts/[id]", "GET /api/posts/[id]"]);
    assert.match(traced.text, /access {3}requireUser \(src\/lib\/guard\.ts\) -> 401/);
    assert.match(traced.text, /reads {4}Post\.findFirst \[where id, authorId\] {2}:7/);
    assert.match(traced.text, /access {3}no check found/);

    const one = await runTrace("get /api/posts/{postId}", { loaded });
    assert.deepEqual(one.ids, ["GET /api/posts/[id]"]);
    const byFile = await runTrace("components/NewPost.tsx", { loaded });
    assert.deepEqual(byFile.ids, ["action createPost (src/app/actions.ts)"]);
    await assert.rejects(runTrace("/api/nothing/posts", { loaded }), (error: unknown) =>
      error instanceof DevmapError && /Closest: /.test(error.hint ?? ""));

    const models = await runData(undefined, { loaded });
    assert.match(models.text, /Post +\d+ writes, \d+ reads in \d+ operations/);
    assert.match(models.text, /User +no access found/);

    const usage = await runData("posts", { loaded, access: "write" });
    assert.equal(usage.usage!.model, "Post");
    assert.match(usage.text, /DELETE \/api\/posts\/\[id\] {2}delete \[where id\]/);
    assert.doesNotMatch(usage.text, /reads/);
    await assert.rejects(runData("Invoice", { loaded }), /No data model matches/);

    const { operations: _operations, ...old } = map;
    await assert.rejects(runTrace("/posts", { loaded: { snapshot: old, stale: false } }), /no operation map/);
  });
});

test("Express: mounted routers, router middleware, unreadable guards and Drizzle filters", async () => {
  await withMap({
    "package.json": pkg({ express: "5.0.0", "drizzle-orm": "0.40.0", "express-jwt": "8.0.0" }),
    "src/app.ts": lines(
      'import express from "express";',
      'import articles from "./routes/articles";',
      "const app = express();",
      'app.use("/api", articles);'
    ),
    "src/db.ts": lines(
      'import { pgTable, text } from "drizzle-orm/pg-core";',
      'export const articles = pgTable("articles", { slug: text("slug"), authorId: text("author_id") });',
      "export const db: any = {};"
    ),
    "src/security.ts": lines(
      'import { expressjwt } from "express-jwt";',
      "export const auth = { required: expressjwt({}) };",
      "export function requireAuth(req: any, res: any, next: any) {",
      "  if (!req.user) return res.status(401).end();",
      "  next();",
      "}"
    ),
    "src/controller.ts": lines(
      'import { and, eq } from "drizzle-orm";',
      'import { articles, db } from "./db";',
      "export const controller = {",
      "  async show(req: any, res: any) {",
      "    res.json(await db.select().from(articles).where(eq(articles.slug, req.params.slug)));",
      "  },",
      "  async remove(req: any, res: any) {",
      "    await db.delete(articles).where(and(eq(articles.slug, req.params.slug), eq(articles.authorId, req.user.id)));",
      "    res.end();",
      "  }",
      "};"
    ),
    "src/routes/articles.ts": lines(
      'import { Router } from "express";',
      'import { controller } from "../controller";',
      'import { auth, requireAuth } from "../security";',
      "const router = Router();",
      'router.get("/articles/:slug", requireAuth, controller.show);',
      'router.delete("/articles/:slug", auth.required, controller.remove);',
      "export default router;"
    )
  }, (_map, operations) => {
    const show = operation(operations, "GET /api/articles/:slug");
    assert.equal(show.file, "src/controller.ts");
    assert.deepEqual(guards(show), ["requireAuth 401"]);
    assert.deepEqual(access(show.data), ["articles.select [slug]"]);

    const remove = operation(operations, "DELETE /api/articles/:slug");
    assert.deepEqual(guards(remove), ["auth.required"]);
    assert.deepEqual(access(remove.data), ["articles.delete [slug,authorId]"]);
  });
});

test("tRPC: procedure bases become guards and hooks become callers", async () => {
  await withMap({
    "package.json": pkg({ next: "16.0.0", react: "19.0.0", "@trpc/server": "11.0.0", "@prisma/client": "6.0.0" }),
    "prisma/schema.prisma": lines("model Post {", "  id String @id", "  published Boolean", "}"),
    "src/server/trpc.ts": lines(
      'import { initTRPC, TRPCError } from "@trpc/server";',
      "const t = initTRPC.create();",
      "const isAuthed = t.middleware(({ ctx, next }: any) => {",
      '  if (!ctx.session) throw new TRPCError({ code: "UNAUTHORIZED" });',
      "  return next();",
      "});",
      "export const router = t.router;",
      "export const publicProcedure = t.procedure;",
      "export const protectedProcedure = t.procedure.use(isAuthed);"
    ),
    "src/server/routers/post.ts": lines(
      'import { publicProcedure, protectedProcedure, router } from "../trpc";',
      "export const postRouter = router({",
      "  list: publicProcedure.query(({ ctx }: any) => ctx.db.post.findMany({ where: { published: true } })),",
      "  remove: protectedProcedure.mutation(({ ctx, input }: any) => ctx.db.post.delete({ where: { id: input } }))",
      "});"
    ),
    "src/server/routers/_app.ts": lines(
      'import { router } from "../trpc";',
      'import { postRouter } from "./post";',
      "export const appRouter = router({ post: postRouter });"
    ),
    "src/components/List.tsx": lines(
      'import { trpc } from "../trpc-client";',
      "export function List() {",
      "  const posts = trpc.post.list.useQuery();",
      "  const remove = trpc.post.remove.useMutation();",
      "  return <ul>{String(posts)}{String(remove)}</ul>;",
      "}"
    ),
    "src/app/page.tsx": lines('import { List } from "../components/List";', "export default () => <List />;")
  }, (_map, operations) => {
    const remove = operation(operations, "MUTATION /trpc/post.remove");
    assert.equal(remove.kind, "procedure");
    assert.deepEqual(remove.wrappers, ["protectedProcedure"]);
    assert.deepEqual(guards(remove), ["protectedProcedure UNAUTHORIZED"]);
    assert.deepEqual(access(remove.data), ["Post.delete [id]"]);
    assert.deepEqual(remove.callers, ["src/components/List.tsx"]);
    assert.deepEqual(remove.screens, ["/"]);

    const list = operation(operations, "QUERY /trpc/post.list");
    assert.deepEqual(list.guards, []);
    assert.deepEqual(access(list.data), ["Post.findMany [published]"]);
  });
});

test("NestJS: UseGuards, injected services and TypeORM repositories", async () => {
  await withMap({
    "package.json": pkg({ "@nestjs/core": "11.0.0", "@nestjs/common": "11.0.0", typeorm: "0.3.0" }),
    "src/auth.guard.ts": lines(
      'import { UnauthorizedException } from "@nestjs/common";',
      "export class AuthGuard {",
      "  canActivate(context: any) {",
      "    if (!context.user) throw new UnauthorizedException();",
      "    return true;",
      "  }",
      "}"
    ),
    "src/user.entity.ts": "export class User { id: string; }\n",
    "src/users.service.ts": lines(
      'import { Injectable, NotFoundException } from "@nestjs/common";',
      'import { InjectRepository } from "@nestjs/typeorm";',
      'import { Repository } from "typeorm";',
      'import { User } from "./user.entity";',
      "@Injectable()",
      "export class UsersService {",
      "  constructor(@InjectRepository(User) private readonly repository: Repository<User>) {}",
      "  async remove(id: string) {",
      "    if (!id) throw new NotFoundException();",
      "    await this.repository.delete({ id });",
      "  }",
      "}"
    ),
    "src/users.controller.ts": lines(
      'import { Controller, Delete, Param, UseGuards } from "@nestjs/common";',
      'import { AuthGuard } from "./auth.guard";',
      'import { UsersService } from "./users.service";',
      '@Controller("users")',
      "export class UsersController {",
      "  constructor(private readonly users: UsersService) {}",
      "  @UseGuards(AuthGuard)",
      '  @Delete(":id")',
      '  remove(@Param("id") id: string) {',
      "    return this.users.remove(id);",
      "  }",
      "}"
    )
  }, (_map, operations) => {
    const remove = operation(operations, "DELETE /users/:id");
    assert.deepEqual(guards(remove), ["AuthGuard 401"]);
    assert.deepEqual(access(remove.data), ["User.delete [id]"]);
    assert.equal(remove.data[0].via, "users.remove");
    assert.deepEqual(remove.errors, ["401", "404"]);
  });
});

test("SvelteKit: load, form actions, inline checks and server hooks", async () => {
  await withMap({
    "package.json": pkg({ "@sveltejs/kit": "2.0.0", svelte: "5.0.0", "drizzle-orm": "0.40.0" }),
    "src/lib/server/schema.ts": lines(
      'import { pgTable, text } from "drizzle-orm/pg-core";',
      'export const notes = pgTable("notes", { id: text("id"), userId: text("user_id") });',
      "export const db: any = {};"
    ),
    "src/hooks.server.ts": "export const handle = async ({ event, resolve }: any) => resolve(event);\n",
    "src/routes/notes/+page.server.ts": lines(
      'import { error } from "@sveltejs/kit";',
      'import { eq } from "drizzle-orm";',
      'import { db, notes } from "../../lib/server/schema";',
      "export const load = async ({ locals }: any) => ({",
      "  notes: await db.select().from(notes).where(eq(notes.userId, locals.user.id))",
      "});",
      "export const actions = {",
      "  remove: async ({ locals, params }: any) => {",
      "    if (!locals.user) error(401);",
      "    await db.delete(notes).where(eq(notes.id, params.id));",
      "  }",
      "};"
    ),
    "src/routes/notes/+page.svelte": '<form method="post" action="?/remove"><button>x</button></form>\n'
  }, (_map, operations) => {
    assert.deepEqual(access(operation(operations, "PAGE /notes").data), ["notes.select [userId]"]);
    const remove = operation(operations, "POST /notes?/remove");
    assert.equal(remove.kind, "action");
    assert.deepEqual(guards(remove), ["check in handler 401"]);
    assert.deepEqual(access(remove.data), ["notes.delete [id]"]);
    assert.deepEqual(remove.screens, ["/notes"]);
    assert.deepEqual(operations.notes, [
      "src/hooks.server.ts runs before every request; its checks are not in the cards."
    ]);
  });
});

test("AdonisJS: controller actions carry the middleware of their registration", async () => {
  await withMap({
    "package.json": pkg({ "@adonisjs/core": "6.0.0", "@prisma/client": "6.0.0" }),
    "adonisrc.ts": "export default {};\n",
    "prisma/schema.prisma": lines("model Post {", "  id Int @id", "}"),
    "app/services/db.ts": lines('import { PrismaClient } from "@prisma/client";', "export const prisma = new PrismaClient();"),
    "app/controllers/posts_controller.ts": lines(
      'import { prisma } from "../services/db.js";',
      "export default class PostsController {",
      "  async show({ params, response }: any) {",
      "    const post = await prisma.post.findFirst({ where: { id: params.id } });",
      "    if (!post) return response.notFound();",
      "    return post;",
      "  }",
      "  async store({ request }: any) {",
      "    return prisma.post.create({ data: request.all() });",
      "  }",
      "}"
    ),
    "start/routes.ts": lines(
      'import router from "@adonisjs/core/services/router";',
      'import { middleware } from "./kernel.js";',
      'const PostsController = () => import("../app/controllers/posts_controller.js");',
      'router.get("/latest/:id", [PostsController, "show"]);',
      "router.group(() => {",
      '  router.resource("posts", PostsController).apiOnly().use(["store"], middleware.admin());',
      '}).prefix("/api").use(middleware.auth());'
    ),
    "start/kernel.ts": "export const middleware = { auth: () => null, admin: () => null };\n"
  }, (_map, operations) => {
    const open = operation(operations, "GET /latest/:id");
    assert.deepEqual(guards(open), []);
    assert.deepEqual(access(open.data), ["Post.findFirst [id]"]);
    assert.deepEqual(open.errors, ["404"]);

    const store = operation(operations, "POST /api/posts");
    assert.deepEqual(guards(store), ["middleware.auth()", "middleware.admin()"]);
    assert.deepEqual(access(store.data), ["Post.create"]);
    assert.deepEqual(guards(operation(operations, "GET /api/posts/:id")), ["middleware.auth()"]);

    // The controller has no `destroy`; the middleware still runs.
    const missing = operation(operations, "DELETE /api/posts/:id");
    assert.deepEqual(guards(missing), ["middleware.auth()"]);
    assert.deepEqual(missing.gaps, ["handler not found"]);
  });
});

test("Koa and Hono: context errors, status assignments and path middleware", async () => {
  await withMap({
    "package.json": pkg({ koa: "2.0.0", "@koa/router": "13.0.0" }),
    "src/auth.ts": lines(
      "export async function requireUser(ctx: any, next: any) {",
      "  if (!ctx.headers.authorization) ctx.throw(401);",
      "  await next();",
      "}"
    ),
    "src/app.ts": lines(
      'import Koa from "koa";',
      'import Router from "@koa/router";',
      'import { requireUser } from "./auth";',
      "const router = new Router();",
      'router.post("/posts", requireUser, async (ctx) => { if (!ctx.request.body) { ctx.status = 422; return; } ctx.body = {}; });',
      "const app = new Koa();",
      "app.use(router.routes());"
    )
  }, (_map, operations) => {
    const create = operation(operations, "POST /posts");
    assert.deepEqual(guards(create), ["requireUser 401"]);
    assert.deepEqual(create.errors, ["401", "422"]);
  });

  await withMap({
    "package.json": pkg({ hono: "4.0.0" }),
    "src/index.ts": lines(
      'import { Hono } from "hono";',
      'import { jwt } from "hono/jwt";',
      "const app = new Hono();",
      'app.use("/admin/*", jwt({ secret: "x" }));',
      'app.get("/admin/stats", (c) => c.text("ok"));',
      'app.get("/health", (c) => c.text("ok"));',
      "export default app;"
    )
  }, (_map, operations) => {
    assert.deepEqual(guards(operation(operations, "GET /admin/stats")), ['jwt({ secret: "x" })']);
    assert.deepEqual(guards(operation(operations, "GET /health")), []);
  });
});

test("a helper most operations use is listed once", async () => {
  const routes = ["a", "b", "c", "d", "e", "f"];
  await withMap({
    "package.json": pkg({ express: "5.0.0", "@prisma/client": "6.0.0" }),
    "prisma/schema.prisma": lines("model User {", "  id Int @id", "}", "model Item {", "  id Int @id", "}"),
    "src/user.ts": lines(
      "declare const prisma: any;",
      "export const currentUser = (id: number) => prisma.user.findUnique({ where: { id } });"
    ),
    "src/app.ts": lines(
      'import express from "express";',
      'import { currentUser } from "./user";',
      "declare const prisma: any;",
      "const app = express();",
      ...routes.map((name) =>
        `app.get("/${name}", async (req: any, res: any) => { await currentUser(1); res.json(await prisma.item.findMany()); });`)
    )
  }, (_map, operations) => {
    assert.deepEqual(operations.shared.map((helper) => [helper.name, helper.usedBy, access(helper.data)]), [
      ["currentUser", 6, ["User.findUnique [id]"]]
    ]);
    assert.deepEqual(access(operation(operations, "GET /a").data), ["Item.findMany []"]);
    assert.deepEqual(findOperations(operations, "/a").map((found) => found.id), ["GET /a"]);
  });
});

test("index.json sends agents to the operation map and writes one file per area", async () => {
  await withMap(nextApp, async (map, operations, root) => {
    assert.equal(map.agentInstructions.defaultMode, "operation-map-first");
    const { areaPaths } = await writeAgentNavigationFiles(root, map);
    const index = JSON.parse(await readFile(join(root, ".devmap", "index.json"), "utf8"));

    assert.match(index.agentInstructions, /devmap trace/);
    assert.match(index.agentInstructions, /"no check found" does not mean public/);
    const counts = Object.values(index.operations.counts as Record<string, number>);
    assert.equal(counts.reduce((sum, count) => sum + count, 0), operations.operations.length);
    assert.ok(index.operations.dataModels.includes("Post"), index.operations.dataModels.join(", "));
    assert.equal(index.operations.commands.data, "devmap data <Model>");
    assert.equal(index.operations.commands.area, "devmap map <area>");
    assert.equal("features" in index, false);

    const areas = index.operations.areas as Array<{ name: string; operations: number; writes?: string[]; file: string }>;
    assert.equal(areas.reduce((sum, area) => sum + area.operations, 0), operations.operations.length);
    assert.equal(areas.length, areaPaths.length);
    const posts = areas.find((area) => area.name === "posts")!;
    assert.deepEqual(posts.writes, ["Post"]);
    assert.match(await readFile(join(root, posts.file), "utf8"), /^- GET \/api\/posts\/\[id\] \| /m);
    assert.match(index.agentInstructions, /operations\.areas/);
  });

  await withMap({
    "package.json": pkg({}),
    "src/index.ts": "export const start = () => true;\n"
  }, async (map, _operations, root) => {
    assert.equal(map.agentInstructions.defaultMode, "file-index-first");
    const { areaPaths } = await writeAgentNavigationFiles(root, map);
    assert.deepEqual(areaPaths, []);
    const index = JSON.parse(await readFile(join(root, ".devmap", "index.json"), "utf8"));
    assert.equal("operations" in index, false);
    assert.doesNotMatch(index.agentInstructions, /devmap trace/);
  });
});

test("a file that only mentions Nest middleware is not reported", async () => {
  await withMap({
    "package.json": pkg({}),
    "src/notes.ts": lines(
      'export const words = ["MiddlewareConsumer", ".forRoutes("];',
      "export const guard = { provide: APP_GUARD };"
    ),
    "src/app.module.ts": lines(
      'import { MiddlewareConsumer, Module } from "@nestjs/common";',
      "@Module({})",
      "export class AppModule {",
      '  configure(consumer: MiddlewareConsumer) { consumer.apply(log).forRoutes("*"); }',
      "}"
    )
  }, (_map, operations) => {
    assert.deepEqual(operations.notes, [
      "src/app.module.ts applies middleware to some routes; it is not in the cards."
    ]);
  });
});

test("client paths match the route with the most literal segments", () => {
  assert.equal(matchRoute(["api", "users", "*"], "/api/users/:id"), 2);
  assert.equal(matchRoute(["api", "users", "me"], "/api/users/me"), 3);
  assert.equal(matchRoute(["api", "users", "me"], "/api/users/[id]"), 2);
  assert.equal(matchRoute(["api", "docs", "a", "b"], "/api/docs/[...slug]"), 2);
  assert.equal(matchRoute(["api", "docs"], "/api/docs/[[...slug]]"), 2);
  assert.equal(matchRoute(["api", "*"], "/api/users"), undefined);
  assert.equal(matchRoute(["api", "users"], "/api/users/:id"), undefined);
});

test("map shows areas, one area, and the operations behind a file", async () => {
  await withMap(nextApp, async (map) => {
    const loaded = { snapshot: map, stale: false };
    const options = { loaded, write: false };

    const overview = await runMap(undefined, options);
    assert.equal(overview.mode, "project");
    assert.match(overview.markdown, /## Areas \(\d+, \d+ operations\)/);
    assert.match(overview.markdown, /^ *posts +\d+ +Post +\d+$/m);
    assert.match(overview.markdown, /no check found/);
    assert.match(overview.mermaid, /\["posts"\] --> n\d+\["Post"\]/);

    assert.equal((await runMap("post", options)).target, "posts");
    assert.equal((await runMap("posts", options)).mode, "area");
    const area = await runMap("Posts", options);
    assert.equal(area.mode, "area");
    assert.equal(area.target, "posts");
    assert.match(area.markdown, /^- GET \/api\/posts\/\[id\] \| /m);
    assert.match(area.markdown, /src\/lib\/guard\.ts \(1 of \d+\)|## Files most of its operations go through/);
    assert.doesNotMatch(area.markdown, /^# posts:/m);

    const file = await runMap("src/lib/guard.ts", options);
    assert.equal(file.mode, "file");
    assert.match(file.markdown, /## Operations that read this file \(\d+\)/);
    assert.match(file.markdown, /GET \/api\/posts\/\[id\] \(posts\)/);

    await assert.rejects(runMap("nothing-here", options), (error: unknown) =>
      error instanceof DevmapError && /Areas: /.test(error.hint ?? ""));
  });
});

test("trace --diagram draws the order the code gives and says where it is not known", async () => {
  await withMap(nextApp, async (map) => {
    const loaded = { snapshot: map, stale: false };
    const traced = await runTrace("GET /api/posts/[id]", { loaded, diagram: true });
    const [diagram] = traced.diagrams!;
    assert.match(diagram, /^sequenceDiagram/);
    const order = ["check requireUser -> 401 (line 5)", "read Post.findFirst [id, authorId] (line 7)", "can answer 401, 404"];
    const at = order.map((step) => diagram.indexOf(step));
    assert.ok(at.every((index) => index >= 0), diagram);
    assert.deepEqual([...at].sort((left, right) => left - right), at);
    assert.match(traced.text, /```mermaid\nsequenceDiagram/);

    const plain = await runTrace("GET /api/posts/[id]", { loaded });
    assert.equal(plain.diagrams, undefined);
    assert.doesNotMatch(plain.text, /sequenceDiagram/);

    // A page checks in its layout, so that step has no line and is listed apart.
    const page = await runTrace("PAGE /posts", { loaded, diagram: true });
    assert.match(page.diagrams![0], /order not known/);
    assert.doesNotMatch(page.diagrams![0], /[;#]/);
  });
});

test("the overview lists the areas of the map", async () => {
  await withMap(nextApp, (map) => {
    const overview = buildOverview(map);
    const posts = overview.areas!.find((area) => area.name === "posts")!;
    assert.deepEqual(posts.writes, ["Post"]);
    assert.ok(posts.operations >= 2);
    assert.equal(buildOverview({ ...map, operations: undefined }).areas, undefined);
  });
});

test("onboarding is built from the map: areas, what to trace first, what the map cannot see", async () => {
  await withMap(nextApp, (map) => {
    const model = buildOnboardingModel(map, "en");
    assert.ok(model.areas.some((area) => area.name === "posts" && area.writes.includes("Post")));
    assert.deepEqual(model.traceFirst.map((item) => item.model), ["Post"]);
    assert.match(model.traceFirst[0].operation, /^(POST|action|DELETE)/);
    assert.ok(model.mapLimits.some((limit) => /no check found/.test(limit)));

    const markdown = buildOnboardingMarkdown(model);
    assert.match(markdown, /^## Areas$/m);
    assert.doesNotMatch(markdown, /^## What's inside$/m);
    assert.match(markdown, /^## Trace these first$/m);
    assert.match(markdown, /^- `devmap trace "[^"]+"` \(Post\)$/m);
    assert.match(markdown, /^## What the map can't see$/m);

    // A project without operations has no area or trace sections.
    const bare = buildOnboardingModel({ ...map, operations: undefined }, "en");
    assert.deepEqual([bare.areas, bare.traceFirst, bare.mapLimits], [[], [], []]);
    assert.doesNotMatch(buildOnboardingMarkdown(bare), /## Areas|Trace these first/);
  });
});

const cliApp: Record<string, string> = {
  "package.json": JSON.stringify({ name: "tool", bin: { tool: "src/index.ts" }, dependencies: { commander: "14.0.0" } }),
  "src/index.ts": lines(
    'import { Command } from "commander";',
    'import { runBuild } from "./build.js";',
    'import { setKey } from "./keys.js";',
    "const program = new Command();",
    "program",
    '  .command("build")',
    '  .description("Build it")',
    '  .argument("[target]", "folder")',
    '  .option("--fresh", "ignore cache")',
    '  .option("--json", "json")',
    '  .option("--depth <n>", "depth")',
    '  .alias("b")',
    "  .action((target, options) => runBuild(target, options));",
    'const config = program.command("config").description("Settings");',
    "config",
    '  .command("key")',
    '  .argument("[value]")',
    "  .action((value) => setKey(value));",
    "config",
    '  .command("model <name>")',
    "  .action((name) => setKey(name));"
  ),
  "src/build.ts": lines("export function runBuild(target: string, options: object) { return [target, options]; }"),
  "src/keys.ts": lines("export function setKey(value?: string) { return value; }")
};

test("a CLI lists its commands, named after their parent, and says nothing about checks", async () => {
  await withMap(cliApp, async (map, operations) => {
    assert.deepEqual(
      operations.operations.map((item) => item.id),
      ["command build", "command config key", "command config model"]
    );
    assert.equal(operation(operations, "command build").kind, "command");
    // A lone top-level command is a singleton area, which the rules fold into `other`.
    assert.equal(operation(operations, "command build").area, "other");
    assert.equal(operation(operations, "command config key").area, "config");

    const overview = await runMap(undefined, { loaded: { snapshot: map, stale: false }, write: false });
    assert.match(overview.markdown, /^ *config +2 +- +-$/m);
    assert.doesNotMatch(overview.markdown, /does not mean they are public/);

    const trace = await runTrace("command build", { loaded: { snapshot: map, stale: false } });
    assert.doesNotMatch(JSON.stringify(trace), /no check found/);

    const onboarding = buildOnboardingModel(map, "en");
    assert.ok(onboarding.areas.every((area) => area.noCheck === undefined));
    assert.deepEqual(onboarding.mapLimits.filter((limit) => /no check found/.test(limit)), []);
  });
});

test("a library lists the functions its published entry exports, and only when nothing else is found", async () => {
  await withMap({
    "package.json": JSON.stringify({ name: "lib", main: "src/index.ts" }),
    "src/index.ts": lines(
      'export { parse } from "./parse.js";',
      "export const VERSION = \"1\";",
      "export function format(value: string) { return value.trim(); }"
    ),
    "src/parse.ts": lines("export function parse(text: string) { return text.split(\",\"); }"),
    "src/internal.ts": lines("export function hidden() { return 1; }")
  }, (_map, operations) => {
    assert.deepEqual(operations.operations.map((item) => item.id), ["export format", "export parse"]);
    assert.equal(operation(operations, "export parse").file, "src/parse.ts");
  });

  await withMap({ ...nextApp, "package.json": JSON.stringify({ name: "app", main: "src/lib/prisma.ts", dependencies: JSON.parse(nextApp["package.json"]).dependencies }) }, (_map, operations) => {
    assert.ok(operations.operations.every((item) => item.kind !== "export"));
  });
});

test("command names are left out when the parent or the name cannot be told", async () => {
  await withMap({
    "package.json": JSON.stringify({ name: "tool", bin: { tool: "src/index.ts" }, dependencies: { commander: "14.0.0" } }),
    "src/index.ts": lines(
      'import { Command, program } from "commander";',
      'const run = (name: string) => name;',
      'let group = program.command("first");',
      'group.command("x").action(() => run("x"));',
      'group = program.command("second");',
      'const dynamic = program.command(`${process.env.NS}-group`);',
      'dynamic.command("sub").action(() => run("sub"));',
      'function register(parent: Command) { parent.command("deploy").action(() => run("deploy")); }',
      'export const login = new Command().name("login").action(() => run("login"));',
      'const config = new Command("config");',
      'config.command("set <key>").action(() => run("set"));',
      'program.addCommand(config);',
      'program.command("list, ls").action(() => run("list"));'
    )
  }, (_map, operations) => {
    assert.deepEqual(
      operations.operations.map((item) => item.id),
      ["command config set", "command list", "command login"]
    );
    assert.match((operations.limits ?? []).join(" "), /addCommand/);
  });
});

test("exports of workspace packages are named by package (one-function packages fold into other) and capped", async () => {
  const many = Array.from({ length: 205 }, (_, index) => `export function f${index}() { return ${index}; }`);
  await withMap({
    "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
    "packages/a/package.json": JSON.stringify({ name: "a", main: "src/index.ts" }),
    "packages/a/src/index.ts": lines("export function parse() { return 1; }"),
    "packages/b/package.json": JSON.stringify({ name: "b", main: "src/index.ts" }),
    "packages/b/src/index.ts": lines("export function parse() { return 2; }"),
    "packages/c/package.json": JSON.stringify({ name: "c", main: "src/index.ts" }),
    "packages/c/src/index.ts": lines(...many)
  }, (_map, operations) => {
    assert.ok(operations.operations.every((item) => item.kind === "export"));
    assert.equal(operations.operations.length, 200);
    assert.deepEqual([...new Set(operations.operations.map((item) => item.area))].sort(), ["c", "other"]);
    assert.match((operations.limits ?? []).join(" "), /first 200/);
  });
});

test("a signature-verifying wrapper from a package counts as the access check", async () => {
  await withMap({
    "package.json": pkg({ next: "16.0.0", react: "19.0.0", "@upstash/qstash": "2.0.0" }),
    "next.config.mjs": "export default {};\n",
    "src/app/api/hook/route.ts": lines(
      'import { verifySignatureAppRouter } from "@upstash/qstash/nextjs";',
      "async function handler(_request: Request) {",
      "  return Response.json({ ok: true });",
      "}",
      "export const POST = verifySignatureAppRouter(handler);"
    )
  }, (_map, operations) => {
    const hook = operation(operations, "POST /api/hook");
    assert.deepEqual(hook.wrappers, ["verifySignatureAppRouter"]);
    assert.deepEqual(hook.guards.map((guard) => guard.name), ["verifySignatureAppRouter"]);
    assert.equal(lacksCheck(hook), false);
  });
});

test("area files leave out reads a page only inherits from a layout", async () => {
  await withMap({
    "package.json": pkg({ "@sveltejs/kit": "2.0.0", svelte: "5.0.0", "drizzle-orm": "0.40.0" }),
    "src/lib/server/schema.ts": lines(
      'import { pgTable, text } from "drizzle-orm/pg-core";',
      'export const products = pgTable("products", { id: text("id"), businessId: text("business_id") });',
      'export const notes = pgTable("notes", { id: text("id"), userId: text("user_id") });',
      "export const db: any = {};"
    ),
    "src/routes/+layout.server.ts": lines(
      'import { eq } from "drizzle-orm";',
      'import { db, products } from "../lib/server/schema";',
      "export const load = async ({ locals }: any) => {",
      "  if (!locals.user) return {};",
      "  return { products: await db.select().from(products).where(eq(products.businessId, locals.user.businessId)) };",
      "};"
    ),
    "src/routes/login/+page.svelte": "<h1>Login</h1>\n",
    "src/routes/notes/+page.server.ts": lines(
      'import { eq } from "drizzle-orm";',
      'import { db, notes } from "../../lib/server/schema";',
      "export const load = async ({ locals }: any) => ({",
      "  notes: await db.select().from(notes).where(eq(notes.userId, locals.user.id))",
      "});"
    ),
    "src/routes/notes/+page.svelte": "<h1>Notes</h1>\n"
  }, async (map, operations, root) => {
    const login = operation(operations, "PAGE /login");
    assert.ok(access(login.data).some((item) => item.startsWith("products.")), "the trace still shows the layout read");

    await writeAgentNavigationFiles(root, map);
    const folder = join(root, ".devmap", "areas");
    const areas = await Promise.all((await readdir(folder)).map((name) => readFile(join(folder, name), "utf8")));
    const text = areas.join("\n");
    assert.match(text, /PAGE \/login[^\n]*/);
    assert.doesNotMatch(text.split("\n").find((line) => line.includes("PAGE /login")) ?? "", /reads/);
    assert.match(text.split("\n").find((line) => line.includes("PAGE /notes")) ?? "", /reads notes/);
  });
});

test("nested Prisma writes count for the related model, and connect does not", async () => {
  await withMap({
    "package.json": pkg({ next: "16.0.0", react: "19.0.0", "@prisma/client": "6.0.0" }),
    "next.config.mjs": "export default {};\n",
    "prisma/schema.prisma": lines(
      "model Note {", "  id Int @id", "  items Item[]", "  tags Tag[]", "}",
      "model Item {", "  id Int @id", "  noteId Int", "  note Note @relation(fields: [noteId], references: [id])",
      "  comments Comment[]", "}",
      "model Comment {", "  id Int @id", "  itemId Int", "  item Item @relation(fields: [itemId], references: [id])", "}",
      "model Tag {", "  id Int @id", "  notes Note[]", "}"
    ),
    "src/lib/prisma.ts": lines('import { PrismaClient } from "@prisma/client";', "export const prisma = new PrismaClient();"),
    "src/app/api/notes/route.ts": lines(
      'import { prisma } from "@/lib/prisma";',
      "export async function POST() {",
      "  const note = await prisma.note.create({",
      "    data: { items: { create: [{ comments: { create: { text: 1 } } }] }, tags: { connect: [{ id: 1 }] } }",
      "  });",
      "  return Response.json(note);",
      "}"
    ),
    "src/app/api/notes/[id]/route.ts": lines(
      'import { prisma } from "@/lib/prisma";',
      "export async function PUT() {",
      "  await prisma.note.update({ where: { id: 1 }, data: { items: { updateMany: { where: { id: 2 }, data: {} } } } });",
      "  return Response.json({});",
      "}"
    ),
    "src/app/api/spread/route.ts": lines(
      'import { prisma } from "@/lib/prisma";',
      "export async function POST(request: Request) {",
      "  const withItems = (await request.json()).items;",
      "  await prisma.note.create({ data: { ...(withItems && { items: { create: [{}] } }) } });",
      "  return Response.json({});",
      "}"
    )
  }, (_map, operations) => {
    assert.ok(access(operation(operations, "POST /api/spread").data).includes("Item.create"), "a conditional spread still writes");
    const create = access(operation(operations, "POST /api/notes").data);
    assert.ok(create.includes("Note.create"), create.join(", "));
    assert.ok(create.includes("Item.create"), create.join(", "));
    assert.ok(create.includes("Comment.create"), create.join(", "));
    assert.ok(!create.some((item) => item.startsWith("Tag.")), `connect only links: ${create.join(", ")}`);

    const update = access(operation(operations, "PUT /api/notes/[id]").data);
    assert.ok(update.includes("Item.updateMany"), update.join(", "));
  });
});

const FASTIFY_PACKAGE = pkg({ fastify: "4.0.0" });

test("Fastify routes written as a chain are mapped", async () => {
  await withMap({
    "package.json": FASTIFY_PACKAGE,
    "src/index.js": lines(
      'const follow = require("./follow");',
      "const fastify = require('fastify')();",
      'fastify.register(follow, { prefix: "/api" });'
    ),
    "src/follow.js": lines(
      "module.exports = async function (fastify) {",
      "  fastify",
      "    .post('/follow', async (req) => {",
      "      const body = req.body;",
      "      return body;",
      "    })",
      "    .get('/following/me', getMine)",
      "    .get('/followers/:userId', { schema: {} }, getFollowers);",
      "  fastify.get('/later', getMine);",
      "};",
      "async function getMine() { return []; }",
      "async function getFollowers() { return []; }"
    )
  }, (_map, operations) => {
    const ids = operations.operations.map((item) => item.id).sort();
    assert.deepEqual(ids, [
      "GET /api/followers/:userId", "GET /api/following/me", "GET /api/later", "POST /api/follow"
    ]);
  });
});

test("a Fastify addHook guards the routes of its own plugin and not the ones outside it", async () => {
  await withMap({
    "package.json": FASTIFY_PACKAGE,
    "src/index.js": lines(
      'const users = require("./users");',
      'const fastify = require("fastify")();',
      'fastify.register(users, { prefix: "/api" });'
    ),
    "src/users.js": lines(
      "module.exports = async function (fastify) {",
      "  fastify.post('/login', loginHandler);",
      "  fastify.register(async function (fastify) {",
      "    fastify.addHook('preHandler', fastify.authPreHandler);",
      "    fastify.get('/me', meHandler);",
      "  });",
      "};",
      "async function loginHandler() { return {}; }",
      "async function meHandler() { return {}; }"
    )
  }, (_map, operations) => {
    assert.equal(lacksCheck(operation(operations, "POST /api/login")), true);
    const me = operation(operations, "GET /api/me");
    assert.equal(lacksCheck(me), false);
    assert.deepEqual(me.guards.map((guard) => guard.name), ["fastify.authPreHandler"]);
  });
});

test("Nest middleware named in forRoutes counts for the routes it names", async () => {
  await withMap({
    "package.json": pkg({ "@nestjs/core": "10.0.0", "@nestjs/common": "10.0.0" }),
    "src/app.module.ts": lines(
      'import { MiddlewareConsumer, Module, RequestMethod } from "@nestjs/common";',
      'import { AuthMiddleware } from "./auth.middleware";',
      'import { UserController } from "./user.controller";',
      "@Module({ controllers: [UserController] })",
      "export class AppModule {",
      "  configure(consumer: MiddlewareConsumer) {",
      "    consumer.apply(AuthMiddleware).forRoutes(",
      "      { path: 'user', method: RequestMethod.GET },",
      "      { path: 'user', method: RequestMethod.PUT }",
      "    );",
      "  }",
      "}"
    ),
    "src/auth.middleware.ts": lines(
      "export class AuthMiddleware {",
      "  use(req: any, _res: any, next: () => void) {",
      "    if (!req.headers.authorization) throw new Error('unauthorized');",
      "    next();",
      "  }",
      "}"
    ),
    "src/user.controller.ts": lines(
      'import { Controller, Get, Post, Put } from "@nestjs/common";',
      "@Controller()",
      "export class UserController {",
      "  @Get('user') me() { return {}; }",
      "  @Put('user') save() { return {}; }",
      "  @Post('user') create() { return {}; }",
      "}"
    )
  }, (_map, operations) => {
    assert.equal(lacksCheck(operation(operations, "GET /user")), false);
    assert.equal(lacksCheck(operation(operations, "PUT /user")), false);
    assert.equal(lacksCheck(operation(operations, "POST /user")), true, "POST is not in forRoutes");
  });
});
