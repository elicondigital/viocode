export const BOARD_PAGE_SIZE = 20;

export function boardQuery(options: {
  limit?: number;
  offset?: number;
  status?: string;
  q?: string;
  limits?: Record<string, number>;
}): string {
  const params = new URLSearchParams();
  if (options.limit != null) params.set("limit", String(options.limit));
  if (options.offset != null) params.set("offset", String(options.offset));
  if (options.status) params.set("status", options.status);
  if (options.q?.trim()) params.set("q", options.q.trim());
  if (options.limits && Object.keys(options.limits).length > 0) {
    params.set(
      "limits",
      Object.entries(options.limits)
        .map(([status, count]) => `${status}:${count}`)
        .join(","),
    );
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export function loadedColumnLimits(columns: Array<{ id: string; cards: unknown[] }>, pageSize = BOARD_PAGE_SIZE): Record<string, number> {
  const limits: Record<string, number> = {};
  for (const column of columns) {
    limits[column.id] = Math.max(pageSize, column.cards.length);
  }
  return limits;
}
