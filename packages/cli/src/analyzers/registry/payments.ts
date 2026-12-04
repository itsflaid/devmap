import type { SignalDescriptor } from "./types.js";

export const DESCRIPTORS: SignalDescriptor[] = [
  {
    name: "Stripe",
    category: "provider",
    importNames: ["stripe"],
  },
  {
    name: "Midtrans",
    category: "provider",
    importNames: ["midtrans"],
  },
];