export type SignalCategory = "provider" | "ai-provider";

export type SignalDescriptor = {
  name: string;
  category: SignalCategory;
  importNames?: string[];
  importPrefixes?: string[];
  contentSignals?: string[];
  hosts?: string[];
};
