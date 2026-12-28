import { CLI_AGENT_SPECS, type AgentAdapter, type AgentDescriptor } from "@viocode/core";
import { createCliAdapter } from "./cli.js";
import { MockAdapter } from "./mock.js";

export type AgentRegistry = Map<string, AgentAdapter>;

export function createRegistry(): AgentRegistry {
  const registry: AgentRegistry = new Map();
  registry.set("mock", new MockAdapter());
  for (const spec of CLI_AGENT_SPECS) registry.set(spec.id, createCliAdapter(spec));
  return registry;
}

export async function describeRegistry(registry: AgentRegistry): Promise<AgentDescriptor[]> {
  const descriptors: AgentDescriptor[] = [];
  for (const adapter of registry.values()) {
    const spec = CLI_AGENT_SPECS.find((item) => item.id === adapter.id);
    descriptors.push({
      id: adapter.id,
      label: adapter.label,
      kind: spec ? "cli" : "local",
      command: spec?.command ?? null,
      available: await adapter.available(),
    });
  }
  return descriptors;
}
