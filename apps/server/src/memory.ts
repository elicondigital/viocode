import type { AgentMemory, CreateMemoryInput, MemoryTier, UpdateMemoryInput } from "@viocode/core";
import { cosineSimilarity, type EmbeddingProvider } from "./embeddings.js";
import type { QdrantClient } from "./qdrant.js";
import type { Store } from "./store.js";

export interface MemoryFilter {
  agentId?: string | null;
  projectId?: string | null;
  organizationId?: string | null;
  tier?: MemoryTier | null;
}

export class MemoryStore {
  constructor(
    private readonly store: Store,
    private readonly embeddings: EmbeddingProvider,
    private readonly qdrant: QdrantClient | null,
  ) {}

  async add(
    input: CreateMemoryInput & {
      agentId: string | null;
      organizationId?: string | null;
      contributorType?: "user" | "agent" | null;
      contributorId?: string | null;
      contributorName?: string | null;
    },
  ): Promise<AgentMemory> {
    const embedding = await this.embeddings.embed(input.text);
    const memory = await this.store.insertMemory({ ...input, embedding });
    await this.index(memory, embedding);
    return memory;
  }

  async update(id: string, patch: UpdateMemoryInput): Promise<AgentMemory> {
    const existing = await this.store.getMemory(id);
    if (!existing) throw new Error("Memory not found.");
    const text = patch.text ?? existing.text;
    const embedding = patch.text ? await this.embeddings.embed(text) : undefined;
    const memory = await this.store.updateMemory(id, { ...patch, embedding });
    if (embedding) await this.index(memory, embedding);
    return memory;
  }

  async list(filter: MemoryFilter): Promise<AgentMemory[]> {
    const rows = await this.store.listMemoryRows(filter.organizationId ?? undefined);
    return rows.filter((row) => matchesFilter(row, filter)).map(({ embedding: _embedding, ...memory }) => memory);
  }

  async search(query: string, filter: MemoryFilter, limit = 8): Promise<AgentMemory[]> {
    const vector = await this.embeddings.embed(query);
    if (this.qdrant) {
      try {
        await this.qdrant.ensureCollection(vector.length);
        const hits = await this.qdrant.search(
          vector,
          limit * 3,
          filter.organizationId
            ? { must: [{ key: "organizationId", match: { value: filter.organizationId } }] }
            : undefined,
        );
        const memories: AgentMemory[] = [];
        for (const hit of hits) {
          const memory = await this.store.getMemory(hit.id);
          if (memory && matchesFilter(memory, filter)) memories.push({ ...memory, score: hit.score });
          if (memories.length >= limit) break;
        }
        if (memories.length > 0) return memories;
      } catch (error) {
        console.warn("Qdrant search failed, falling back to in-database cosine search.", error);
      }
    }
    const rows = await this.store.listMemoryRows(filter.organizationId ?? undefined);
    return rows
      .filter((row) => matchesFilter(row, filter))
      .map((row) => ({ ...row, score: cosineSimilarity(vector, row.embedding) }))
      .sort((left, right) => (right.score ?? 0) - (left.score ?? 0))
      .slice(0, limit)
      .map(({ embedding: _embedding, ...memory }) => memory);
  }

  async remove(id: string): Promise<void> {
    await this.store.deleteMemory(id);
    if (this.qdrant) {
      try {
        await this.qdrant.remove(id);
      } catch {
        /* database delete already succeeded */
      }
    }
  }

  private async index(memory: AgentMemory, embedding: number[]): Promise<void> {
    if (!this.qdrant) return;
    try {
      await this.qdrant.ensureCollection(embedding.length);
      await this.qdrant.upsert({
        id: memory.id,
        vector: embedding,
        payload: {
          agentId: memory.agentId,
          projectId: memory.projectId,
          organizationId: memory.organizationId,
          scope: memory.scope,
          tier: memory.tier,
          text: memory.text,
        },
      });
    } catch (error) {
      console.warn("Qdrant index failed, memory is stored in the database.", error);
    }
  }
}

function matchesFilter(
  memory: {
    agentId: string | null;
    projectId: string | null;
    scope: string;
    tier?: string;
    organizationId?: string | null;
  },
  filter: MemoryFilter,
): boolean {
  if (filter.organizationId && memory.organizationId && memory.organizationId !== filter.organizationId) return false;
  const tier = memory.tier === "consciousness" || memory.tier === "collective" ? memory.tier : "memory";
  if (filter.tier && tier !== filter.tier) return false;
  if (filter.tier === "collective") return tier === "collective";
  if (filter.agentId) {
    if (tier === "collective") return false;
    const own = memory.agentId === filter.agentId;
    const shared = memory.scope === "project" && (!filter.projectId || memory.projectId === filter.projectId);
    if (!own && !shared) return false;
  }
  if (filter.projectId && memory.projectId && memory.projectId !== filter.projectId && tier !== "collective") return false;
  return true;
}
