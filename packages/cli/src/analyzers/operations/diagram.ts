import { RAW_SQL } from "./dataAccess.js";
import type { DataAccess, Operation } from "./types.js";

/**
 * A sequence diagram of one operation. The order is only drawn where the code
 * gives it: what is written in the operation's own file is sorted by line, and
 * what happens in other files comes after, under a note that says so. Branches
 * are not drawn: a check that sits in an `if` is drawn like any other.
 */

const MESSAGE_LIMIT = 90;

type Step = { line: number; text: string; arrow: "->>" | "-->>"; to: "H" | "D" };

export function buildTraceDiagram(operation: Operation): string {
  const lines = [
    "sequenceDiagram",
    "  participant C as Client",
    `  participant H as ${label(operation.id.length > MESSAGE_LIMIT ? operation.path : operation.id)}`,
    "  participant D as Data",
    "  C->>H: request"
  ];
  if (operation.wrappers.length > 0) {
    lines.push(`  Note over H: wrapped by ${label(operation.wrappers.join(", "))}`);
  }

  const own: Step[] = [];
  const elsewhere: string[] = [];
  const home = operation.file;

  for (const guard of operation.guards) {
    const codes = guard.errors.length > 0 ? ` -> ${guard.errors.join("/")}` : "";
    const text = `${guard.name.startsWith("check") ? "" : "check "}${guard.name}${codes}`;
    if (guard.line !== undefined) own.push({ line: guard.line, text, arrow: "->>", to: "H" });
    else elsewhere.push(`H->>H: ${label(text)}`);
  }
  for (const call of operation.calls) {
    if (operation.guards.some((guard) => guard.name === call.name && guard.file === call.file)) continue;
    if (call.line !== undefined) own.push({ line: call.line, text: `call ${call.name}`, arrow: "->>", to: "H" });
    else elsewhere.push(`H->>H: ${label(`call ${call.name}`)}`);
  }
  for (const access of operation.data) {
    const text = `${accessName(access)}${access.filter ? ` [${access.filter.join(", ") || "no where"}]` : ""}`;
    const verb = access.access === "write" ? "write" : "read";
    // A query inside a helper runs where the handler calls the helper, not where the helper declares it.
    const calledAt = access.via ? operation.calls.find((call) => call.name === access.via && call.file === home)?.line : undefined;
    if (access.file === home && !access.via) own.push({ line: access.line, text: `${verb} ${text}`, arrow: "->>", to: "D" });
    else if (calledAt !== undefined) own.push({ line: calledAt, text: `${verb} ${text} via ${access.via}`, arrow: "->>", to: "D" });
    else elsewhere.push(`H->>D: ${label(`${verb} ${text} (${access.file}:${access.line})`)}`);
  }

  own.sort((left, right) => left.line - right.line);
  for (const step of own) {
    lines.push(`  H${step.arrow}${step.to}: ${label(`${step.text} (line ${step.line})`)}`);
  }
  if (elsewhere.length > 0) {
    lines.push("  Note over H,D: order not known: the steps below happen in other files");
    lines.push(...elsewhere.map((step) => `  ${step}`));
  }
  if (operation.errors.length > 0) {
    lines.push(`  H-->>C: can answer ${label(operation.errors.join(", "))}`);
  } else {
    lines.push("  H-->>C: response");
  }
  if (operation.gaps.length > 0) {
    lines.push(`  Note over H: not followed: ${label(operation.gaps.join("; "))}`);
  }
  return lines.join("\n");
}

function accessName(access: DataAccess): string {
  return access.model === RAW_SQL ? `raw SQL ${access.operation}` : `${access.model}.${access.operation}`;
}

/** Mermaid ends a message at `;` and reads `#` as an entity. */
function label(text: string): string {
  const clean = text.replace(/[\r\n]+/g, " ").replace(/;/g, ",").replace(/#/g, "＃").replace(/"/g, "'").trim();
  return clean.length > MESSAGE_LIMIT ? `${clean.slice(0, MESSAGE_LIMIT - 1)}…` : clean;
}
