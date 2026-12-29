import { CLI_AGENT_SPECS, type AgentAdapter, type AgentDescriptor } from "@viocode/core";
import { createApiAdapter } from "./api.js";
import { createCliAdapter } from "./cli.js";
import { MockAdapter } from "./mock.js";

export type AgentRegistry = Map<string, AgentAdapter>;

export interface RegistrySecrets {
  anthropic: () => Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }>;
  openai: () => Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }>;
  openrouter: () => Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }>;
}

export function createRegistry(secrets?: RegistrySecrets, fetchImpl?: typeof fetch): AgentRegistry {
  const registry: AgentRegistry = new Map();
  registry.set("mock", new MockAdapter());
  for (const spec of CLI_AGENT_SPECS) registry.set(spec.id, createCliAdapter(spec));
  registry.set(
    "api-claude",
    createApiAdapter({
      id: "api-claude",
      label: "Claude API",
      kind: "anthropic",
      defaultModel: "claude-sonnet-4-5",
      defaultBaseUrl: "https://api.anthropic.com",
      getConfig: secrets?.anthropic ?? (async () => ({ apiKey: null, baseUrl: null, model: null })),
      fetchImpl,
    }),
  );
  registry.set(
    "api-openai",
    createApiAdapter({
      id: "api-openai",
      label: "OpenAI API",
      kind: "openai",
      defaultModel: "gpt-4.1",
      defaultBaseUrl: "https://api.openai.com/v1",
      getConfig: secrets?.openai ?? (async () => ({ apiKey: null, baseUrl: null, model: null })),
      fetchImpl,
    }),
  );
  registry.set(
    "api-codex",
    createApiAdapter({
      id: "api-codex",
      label: "Codex API",
      kind: "openai",
      defaultModel: "gpt-4.1",
      defaultBaseUrl: "https://api.openai.com/v1",
      getConfig: secrets?.openai ?? (async () => ({ apiKey: null, baseUrl: null, model: null })),
      fetchImpl,
    }),
  );
  return registry;
}

export async function describeRegistry(registry: AgentRegistry): Promise<AgentDescriptor[]> {
  const descriptors: AgentDescriptor[] = [];
  for (const adapter of registry.values()) {
    const spec = CLI_AGENT_SPECS.find((item) => item.id === adapter.id);
    const kind = spec ? "cli" : adapter.id.startsWith("api-") ? "api" : "local";
    descriptors.push({
      id: adapter.id,
      label: adapter.label,
      kind,
      command: spec?.command ?? null,
      available: await adapter.available(),
    });
  }
  return descriptors;
}

export function aliasAdapterId(id: string): string {
  if (id === "claude-code" || id === "claude") return "cli-claude";
  if (id === "codex") return "cli-codex";
  if (id === "opencode") return "cli-opencode";
  return id;
}
