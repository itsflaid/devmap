import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function ensureDevmapFile(projectRoot: string): Promise<boolean> {
  const path = join(projectRoot, "DEVMAP.md");

  try {
    await access(path);
    return false;
  } catch {
    await writeFile(path,buildDevmapFile(), "utf8")
    return true;
  }
}

export function buildDevmapFile() {

  return `# DevMap

This repository uses DevMap to create reusable project context for developers and AI agents.

## Project Context

- Operation map: what each endpoint, page and action does, in \`.devmap/snapshot.json\`, grouped into areas
- Area files: \`.devmap/areas/*.md\`, one line per operation
- Agent navigation index: \`.devmap/index.json\`
- Feature maps: \`.devmap/features/*.json\`
- Full analysis archive: \`.devmap/snapshot.json\`
- DevMap config: \`~/.devmap/config.json\`

## Commands

\`\`\`bash
devmap analyze
devmap analyze --fresh
devmap analyze --json
devmap map
devmap map <area or file>
devmap trace <route, id or file>
devmap trace <route> --diagram
devmap data <Model>
devmap doctor
devmap doctor --json
\`\`\`

## Navigation Order

1. \`devmap map\`, \`devmap trace\` and \`devmap data\` — areas, access checks, data reads and writes, errors and callers
2. \`.devmap/index.json\` — project overview, pick a relevant feature
3. \`.devmap/features/*.json\` — focused feature map
4. \`.devmap/snapshot.json\` — full archive, only when the above is insufficient
`;
}
