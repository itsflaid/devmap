import type { SignalDescriptor } from "./types.js";

export const DESCRIPTORS: SignalDescriptor[] = [
  {
    name: "NextAuth",
    category: "provider",
    importNames: ["next-auth", "authjs"],
  },
];