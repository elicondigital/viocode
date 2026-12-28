export interface QdrantPoint {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
}

export interface QdrantSearchHit {
  id: string;
  score: number;
  payload: Record<string, unknown>;
}

export class QdrantClient {
  constructor(
    private readonly baseUrl: string,
    private readonly collection = "viocode_memories",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async ping(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.root()}/readyz`);
      return response.ok;
    } catch {
      return false;
    }
  }

  async ensureCollection(dimensions: number): Promise<void> {
    const existing = await this.fetchImpl(`${this.root()}/collections/${this.collection}`);
    if (existing.ok) return;
    const created = await this.fetchImpl(`${this.root()}/collections/${this.collection}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vectors: { size: dimensions, distance: "Cosine" },
      }),
    });
    if (!created.ok) {
      const detail = await created.text();
      throw new Error(`Could not create Qdrant collection: ${detail}`);
    }
  }

  async upsert(point: QdrantPoint): Promise<void> {
    const response = await this.fetchImpl(`${this.root()}/collections/${this.collection}/points?wait=true`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        points: [{ id: pointId(point.id), vector: point.vector, payload: { ...point.payload, memoryId: point.id } }],
      }),
    });
    if (!response.ok) throw new Error(`Qdrant upsert failed (${response.status}).`);
  }

  async search(vector: number[], limit: number, filter?: Record<string, unknown>): Promise<QdrantSearchHit[]> {
    const response = await this.fetchImpl(`${this.root()}/collections/${this.collection}/points/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vector,
        limit,
        with_payload: true,
        filter,
      }),
    });
    if (!response.ok) throw new Error(`Qdrant search failed (${response.status}).`);
    const body = (await response.json()) as {
      result?: Array<{ id: string | number; score: number; payload?: Record<string, unknown> }>;
    };
    return (body.result ?? []).map((hit) => ({
      id: String(hit.payload?.memoryId ?? hit.id),
      score: hit.score,
      payload: hit.payload ?? {},
    }));
  }

  async remove(memoryId: string): Promise<void> {
    await this.fetchImpl(`${this.root()}/collections/${this.collection}/points/delete?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ points: [pointId(memoryId)] }),
    });
  }

  private root(): string {
    return this.baseUrl.replace(/\/$/, "");
  }
}

function pointId(memoryId: string): string {
  const hex = memoryId.replace(/[^a-f0-9]/gi, "").padEnd(32, "0").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
