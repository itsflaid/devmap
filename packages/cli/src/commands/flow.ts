import { traceCommand, type TraceOptions } from "./trace.js";

/** `flow` is the older name of `trace --diagram`. */
export async function flowCommand(target: string | undefined, options: Omit<TraceOptions, "diagram"> = {}): Promise<void> {
  await traceCommand(target, { ...options, diagram: true });
}
