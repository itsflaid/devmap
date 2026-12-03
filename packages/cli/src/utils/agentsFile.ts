import { appendFile, lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DevmapError } from "./errors.js";

const DEVMAP_AGENTS_MARKER = "<!-- DevMap Instruction Block -->";
const LEGACY_DEVMAP_AGENTS_MARKER = "<!-- DEVMap Instruction Block -->";
const DEVMAP_AGENTS_END_MARKER = "<!-- End DevMap Instruction Block -->";

export const DEVMAP_AGENTS_BLOCK = `${DEVMAP_AGENTS_MARKER}
## DevMap Context

Before working in this repository, read \`DEVMAP.md\` for project metadata and available commands.

### Ask the map first

DevMap groups every endpoint, tRPC procedure, page, server action, CLI command and exported library function into areas and keeps one card for each.

- \`devmap map\`: the areas of the project, what each writes and how many operations have no check found. \`devmap map <area>\` lists the operations of one area; \`devmap map <file>\` names the operations that read a file.
- \`devmap trace <route, id or file>\`: access checks, data reads and writes with their \`where\` keys, errors, callers and pages, with files and lines. Add \`--diagram\` for a sequence diagram. Without a target it lists the operations.
- \`devmap data <Model>\`: the operations that read or write a model. Without a model it lists them.
- With the DevMap MCP server, call \`devmap_map\`, \`devmap_trace\` and \`devmap_data\`.
- \`.devmap/areas/*.md\` lists the operations of each area, one per line.

Read the source a card names before changing it. \`partial\` and \`note:\` lines say what was not followed, and "no check found" does not mean public.

### When the map does not cover the task

1. Read \`.devmap/index.json\`.
2. Open the \`entryPoints\` and \`criticalFiles\` it lists.
3. Fall back to \`.devmap/snapshot.json\` only when the steps above are insufficient: its \`fileIndex\` holds a purpose and search terms for every file.

Do not scan the whole repository. Inspect the smallest relevant set of files first.

### Maintenance

- If \`devmap\` is not installed, use \`npx -y @flaid/devmap <command>\`.
- If \`.devmap/index.json\` is missing, run \`devmap analyze\`.
- If the snapshot may be stale, run \`devmap analyze --fresh\`.
- Use \`--json\` when calling DevMap programmatically.
- Do not edit files inside \`.devmap/\`.
- Never commit API keys or provider credentials.
<!-- End DevMap Instruction Block -->`;

export type AgentsFileStatus = "missing" | "existing" | "integrated" | "outdated";
export type AgentsFileResult = "created" | "appended" | "updated" | "unchanged" | "skipped";

export async function inspectAgentsFile(projectRoot: string): Promise<AgentsFileStatus> {
  const path = join(projectRoot, "AGENTS.md");

  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      throw new DevmapError(
        "Refusing to update a symlinked AGENTS.md.",
        "Replace the symlink with a regular file before running devmap init."
      );
    }

    const content = await readFile(path, "utf8");
    if (blockRange(content)) {
      const inside = content.slice(blockRange(content)!.start, blockRange(content)!.end).replace(/\r\n/g, "\n");
      return inside === DEVMAP_AGENTS_BLOCK ? "integrated" : "outdated";
    }
    return (
      content.includes(DEVMAP_AGENTS_MARKER)
      || content.includes(LEGACY_DEVMAP_AGENTS_MARKER)
    )
      ? "integrated"
      : "existing";
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "missing";
    }

    throw error;
  }
}

/**
 * The block DevMap wrote, from its first marker to its end marker. Only a block
 * with exactly one of each, in order, is replaced; anything else is left alone.
 */
function blockRange(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(DEVMAP_AGENTS_MARKER);
  const end = content.indexOf(DEVMAP_AGENTS_END_MARKER);
  if (start < 0 || end < start) return undefined;
  if (content.indexOf(DEVMAP_AGENTS_MARKER, start + 1) >= 0) return undefined;
  if (content.indexOf(DEVMAP_AGENTS_END_MARKER, end + 1) >= 0) return undefined;
  return { start, end: end + DEVMAP_AGENTS_END_MARKER.length };
}

/**
 * Writes the DevMap block into AGENTS.md. `appendToExisting` and `replaceOutdated`
 * come from the user's confirmation; without them an existing file is not touched.
 */
export async function ensureAgentsFile(
  projectRoot: string,
  appendToExisting: boolean,
  replaceOutdated = false
): Promise<AgentsFileResult> {
  const path = join(projectRoot, "AGENTS.md");
  const status = await inspectAgentsFile(projectRoot);

  if (status === "integrated") {
    return "unchanged";
  }

  if (status === "outdated") {
    if (!replaceOutdated) {
      return "skipped";
    }

    const content = await readFile(path, "utf8");
    const range = blockRange(content);
    if (!range) {
      return "skipped";
    }
    const block = content.includes("\r\n") ? DEVMAP_AGENTS_BLOCK.replace(/\n/g, "\r\n") : DEVMAP_AGENTS_BLOCK;
    await writeFile(
      path,
      `${content.slice(0, range.start)}${block}${content.slice(range.end)}`,
      "utf8"
    );
    return "updated";
  }

  if (status === "existing") {
    if (!appendToExisting) {
      return "skipped";
    }

    const content = await readFile(path, "utf8");
    const separator = content.endsWith("\n") ? "\n" : "\n\n";
    await appendFile(path, `${separator}${DEVMAP_AGENTS_BLOCK}\n`, "utf8");
    return "appended";
  }

  try {
    await writeFile(
      path,
      `# AI Agent Instructions\n\n${DEVMAP_AGENTS_BLOCK}\n`,
      { encoding: "utf8", flag: "wx" }
    );
    return "created";
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return ensureAgentsFile(projectRoot, appendToExisting, replaceOutdated);
    }

    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
