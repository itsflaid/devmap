/**
 * The operation map: one card per thing that can be triggered, with the facts
 * static analysis can point at. Absence of a fact is not proof of absence, so
 * every card also says where reading stopped (`gaps`).
 */
import type { UiGraph } from "./ui.js";

/** `command` is a CLI command; `export` a library function, listed only when nothing else was found. */
export type OperationKind = "endpoint" | "procedure" | "page" | "action" | "command" | "export";

export type DataAccess = {
  model: string;
  /** Client method as written: `findMany`, `insert`, `upsert`. */
  operation: string;
  access: "read" | "write";
  file: string;
  line: number;
  /**
   * Keys of a literal filter, relation keys dotted: `["id", "collection.userId"]`.
   * Empty means a Prisma query without `where`; absent means no filter was read.
   */
  filter?: string[];
  /** The filter, or part of it, is built at runtime, so its keys are unknown. */
  dynamicFilter?: boolean;
  /** The handler's own callee that leads here; absent when the handler does it itself. */
  via?: string;
};

/** A call that can turn the request away, or that reads the session. */
export type Guard = {
  name: string;
  file?: string;
  /** Statuses or error codes it can answer with; empty for a plain session read. */
  errors: string[];
  /**
   * Line of the operation's own file where it is first called, or where the handler
   * first refuses; absent for wrappers, middleware and checks made in another file.
   */
  line?: number;
};

/** `line` is the first call in the operation's own file; `file` is where the callee is. */
export type ProjectCall = { name: string; file: string; line?: number };

export type Operation = {
  /** Unique within the map, e.g. `POST /api/users` or `action createUser (src/actions.ts)`. */
  id: string;
  kind: OperationKind;
  method?: string;
  /** URL path; the exported name for a server action. */
  path: string;
  file: string;
  line?: number;
  /** Group this operation belongs to, from its URL, router or folder. */
  area?: string;
  /** Files whose code was read for this operation, its own file included. */
  files?: string[];
  /** Higher-order functions, procedure bases and middleware around the handler. */
  wrappers: string[];
  guards: Guard[];
  /** Functions of this project the handler calls itself. */
  calls: ProjectCall[];
  data: DataAccess[];
  errors: string[];
  /** Files that call this operation. */
  callers: string[];
  /** Pages whose imports reach one of the callers. */
  screens: string[];
  /** Pages only: ids of the operations their code calls. */
  uses?: string[];
  gaps: string[];
};

/** A helper most operations go through; its data access is listed once, here. */
export type SharedHelper = {
  name: string;
  file: string;
  usedBy: number;
  data: DataAccess[];
};

export type OperationMap = {
  operations: Operation[];
  shared: SharedHelper[];
  /** Project-wide checks that no single card shows, such as Next middleware. */
  notes: string[];
  /** What the map leaves out for a CLI or a library, such as which exports are listed. */
  limits?: string[];
  /** What pages are made of; absent without pages and in older snapshots. */
  ui?: UiGraph;
};

/** A command or an exported function is not asked by a client, so "no check found" says nothing about it. */
export const answersRequests = (operation: Operation): boolean =>
  operation.kind !== "command" && operation.kind !== "export";

export const lacksCheck = (operation: Operation): boolean =>
  answersRequests(operation) && operation.guards.length === 0;

/** How many operations show no check, or undefined when none of them answers requests. */
export function uncheckedCount(operations: Operation[]): number | undefined {
  return operations.some(answersRequests) ? operations.filter(lacksCheck).length : undefined;
}
