import type { AgentMemory, CreateMemoryInput } from "@viocode/core";
import { cosineSimilarity, type EmbeddingProvider } from "./embeddings.js";
import type { QdrantClient } from "./qdrant.js";
import type { Store } from "./store.js";

export class MemoryStore {
  constructor(
    private readonly store: Store,
    private readonly embeddings: EmbeddingProvider,
    private readonly qdrant: QdrantClient | null,
  ) {}

  async add(input: CreateMemoryInput & { agentId: string | null; organizationId?: string | null }): Promise<AgentMemory> {
    const embedding = await this.embeddings.embed(input.text);
    const memory = await this.store.insertMemory({ ...input, embedding });
    if (this.qdrant) {
      try {
        await this.qdrant.ensureCollection(embedding.length);
        await this.qdrant.upsert({
          id: memory.id,
          vector: embedding,
          payload: {
            agentId: memory.agentId,
            projectId: memory.projectId,
            scope: memory.scope,
            text: memory.text,
          },
        });
      } catch (error) {
        console.warn("Qdrant index failed, memory is stored in the database.", error);
      }
    }
    return memory;
  }

  async list(filter: { agentId?: string | null; projectId?: string | null; organizationId?: string | null }): Promise<AgentMemory[]> {
    const rows = await this.store.listMemoryRows(filter.organizationId ?? undefined);
    return rows
      .filter((row) => matchesFilter(row, filter))
      .map(({ embedding: _embedding, ...memory }) => memory);
  }

  async search(
    query: string,
    filter: { agentId?: string | null; projectId?: string | null; organizationId?: string | null },
    limit = 8,
  ): Promise<AgentMemory[]> {
    const vector = await this.embeddings.embed(query);
    if (this.qdrant) {
      try {
        await this.qdrant.ensureCollection(vector.length);
        const hits = await this.qdrant.search(vector, limit * 3);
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
}

function matchesFilter(
  memory: { agentId: string | null; projectId: string | null; scope: string; organizationId?: string | null },
  filter: { agentId?: string | null; projectId?: string | null; organizationId?: string | null },
): boolean {
  if (filter.organizationId && memory.organizationId && memory.organizationId !== filter.organizationId) return false;
  if (filter.agentId) {
    const own = memory.agentId === filter.agentId;
    const shared = memory.scope === "project" && (!filter.projectId || memory.projectId === filter.projectId);
    if (!own && !shared) return false;
  }
  if (filter.projectId && memory.projectId && memory.projectId !== filter.projectId) return false;
  return true;
}
