export async function many<T>(dialect: "sqlite" | "postgres", query: unknown): Promise<T[]> {
  if (dialect === "sqlite") return (query as { all: () => T[] }).all();
  return (await query) as T[];
}

export async function one<T>(dialect: "sqlite" | "postgres", query: unknown): Promise<T | undefined> {
  if (dialect === "sqlite") return (query as { get: () => T | undefined }).get();
  const rows = (await query) as T[];
  return rows[0];
}

export async function run(dialect: "sqlite" | "postgres", query: unknown): Promise<void> {
  if (dialect === "sqlite") {
    (query as { run: () => void }).run();
    return;
  }
  await query;
}

export function asJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code = (error as { code?: string }).code;
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "23505";
}
