import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createProjectMap } from "../src/analyzers/pipeline/projectMap.js";
import { writeAgentNavigationFiles } from "../src/cache/agentNavigation.js";
import { saveSnapshot } from "../src/cache/snapshot.js";
import { runTrace } from "../src/commands/trace.js";

const site: Record<string, string> = {
  "package.json": JSON.stringify({ name: "site", devDependencies: { "@sveltejs/kit": "2.0.0", svelte: "5.0.0" } }),
  "svelte.config.js": "export default {};\n",
  "src/routes/+layout.svelte": '<script>\n  import Nav from "$lib/components/Nav.svelte";\n</script>\n<Nav /><slot />\n',
  "src/routes/+page.svelte": '<script>\n  import { Hero } from "$lib/components";\n</script>\n<Hero />\n',
  "src/routes/work/+page.svelte": '<script>\n  import { Card } from "$lib/components";\n</script>\n<Card />\n',
  "src/lib/components/index.ts":
    'export { default as Hero } from "./Hero.svelte";\nexport { default as Card } from "./Card.svelte";\n',
  "src/lib/components/Nav.svelte": "<nav></nav>\n",
  "src/lib/components/Hero.svelte":
    '<script>\n  import Badge from "./Badge.svelte";\n  import { projects } from "$lib/data";\n</script>\n<Badge />\n',
  "src/lib/components/Badge.svelte": "<span></span>\n",
  "src/lib/components/Card.svelte": "<article></article>\n",
  "src/lib/data.ts": "export const projects = [];\n"
};

async function analyzed(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devmap-ui-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  const map = await createProjectMap(root);
  await saveSnapshot(root, map);
  await writeAgentNavigationFiles(root, map);
  return root;
}

test("pages list their components, and a component or module lists its pages", async (context) => {
  const projectRoot = await analyzed(site);
  context.after(() => rm(projectRoot, { recursive: true, force: true }));
  const trace = (target: string) => runTrace(target, { projectRoot });

  const home = (await trace("PAGE /")).text;
  assert.match(home, /uses +src\/lib\/components\/Nav\.svelte\n +src\/lib\/components\/Hero\.svelte\n +src\/lib\/components\/Badge\.svelte/);
  assert.match(home, /modules +src\/lib\/data\.ts/);
  // The barrel also exports Card, which this page never imports.
  assert.doesNotMatch(home, /Card\.svelte/);

  assert.deepEqual((await trace("hero")).file?.pages, ["/"]);
  assert.deepEqual((await trace("src/lib/data.ts")).file?.usedBy, ["src/lib/components/Hero.svelte"]);
  assert.deepEqual((await trace("Nav.svelte")).file?.pages, ["/", "/work"]);

  const area = await readFile(join(projectRoot, ".devmap/areas/work.md"), "utf8");
  assert.match(area, /PAGE \/work \|.*components Nav, Card/);
});
