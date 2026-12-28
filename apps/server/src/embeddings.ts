export interface EmbeddingProvider {
  readonly id: string;
  readonly dimensions: number;
  embed(text: string): Promise<number[]>;
}

const HASH_DIMS = 64;

export class HashEmbeddingProvider implements EmbeddingProvider {
  readonly id = "hash";
  readonly dimensions = HASH_DIMS;

  async embed(text: string): Promise<number[]> {
    const vector = new Array<number>(HASH_DIMS).fill(0);
    const tokens = tokenize(text);
    for (const token of tokens) {
      const hash = fnv1a(token);
      const index = hash % HASH_DIMS;
      const sign = hash & 1 ? 1 : -1;
      vector[index] = (vector[index] ?? 0) + sign;
    }
    return normalize(vector);
  }
}

export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  readonly id = "openai";
  readonly dimensions = 1536;

  constructor(
    private readonly apiKey: string,
    private readonly model = "text-embedding-3-small",
    private readonly baseUrl = "https://api.openai.com/v1",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async embed(text: string): Promise<number[]> {
    const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: this.model, input: text }),
    });
    if (!response.ok) throw new Error(`OpenAI embeddings failed (${response.status}).`);
    const body = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    const embedding = body.data?.[0]?.embedding;
    if (!embedding) throw new Error("OpenAI embeddings returned no vector.");
    return embedding;
  }
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  readonly id = "ollama";
  readonly dimensions = 768;

  constructor(
    private readonly baseUrl = "http://127.0.0.1:11434",
    private readonly model = "nomic-embed-text",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async embed(text: string): Promise<number[]> {
    const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, prompt: text }),
    });
    if (!response.ok) throw new Error(`Ollama embeddings failed (${response.status}).`);
    const body = (await response.json()) as { embedding?: number[] };
    if (!body.embedding) throw new Error("Ollama embeddings returned no vector.");
    return body.embedding;
  }
}

export function cosineSimilarity(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter((token) => token.length > 1);
}

function fnv1a(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) return vector;
  return vector.map((value) => value / norm);
}
