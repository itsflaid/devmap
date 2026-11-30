import { appendFile, lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DevmapError } from "./errors.js";

const DEVMAP_AGENTS_MARKER = "<!-- DevMap Instruction Block -->";
const LEGACY_DEVMAP_AGENTS_MARKER = "<!-- DEVMap Instruction Block -->";

export const DEVMAP_AGENTS_BLOCK = `${DEVMAP_AGENTS_MARKER}
## DevMap Context

Before working in this repository, read \`DEVMAP.md\` for project metadata and available commands.

### Ask the operation map first

DevMap keeps one card for each endpoint, tRPC procedure, page and server action.

- \`devmap trace <route, id or file>\`: access checks, data reads and writes with their \`where\` keys, errors, callers and pages, with files and lines. Without a target it lists the operations.
- \`devmap data <Model>\`: the operations that read or write a model. Without a model it lists them.
- With the DevMap MCP server, call \`devmap_trace\` and \`devmap_data\`.

Read the source a card names before changing it. \`partial\` and \`note:\` lines say what was not followed, and "no check found" does not mean public.

### When the map does not cover the task

1. Read \`.devmap/index.json\`.
2. Pick the relevant feature by name or keywords.
3. Open the matching \`.devmap/features/*.json\` map.
4. Inspect only files listed in \`sourcePriority\` first.
5. Fall back to \`.devmap/snapshot.json\` only when the steps above are insufficient.

Do not scan the whole repository. Inspect the smallest relevant set of files first.

### Maintenance

- If \`devmap\` is not installed, use \`npx -y @flaid/devmap <command>\`.
- If \`.devmap/index.json\` is missing, run \`devmap analyze\`.
- If the snapshot may be stale, run \`devmap analyze --fresh\`.
- Use \`--json\` when calling DevMap programmatically.
- Do not edit files inside \`.devmap/\`.
- Never commit API keys or provider credentials.
<!-- End DevMap Instruction Block -->`;

export type AgentsFileStatus = "missing" | "existing" | "integrated";
export type AgentsFileResult = "created" | "appended" | "unchanged" | "skipped";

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

export async function ensureAgentsFile(
  projectRoot: string,
  appendToExisting: boolean
): Promise<AgentsFileResult> {
  const path = join(projectRoot, "AGENTS.md");
  const status = await inspectAgentsFile(projectRoot);

  if (status === "integrated") {
    return "unchanged";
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
      return ensureAgentsFile(projectRoot, appendToExisting);
    }

    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
