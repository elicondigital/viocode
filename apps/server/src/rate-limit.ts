export interface RateLimitResult {
  ok: boolean;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  hit(key: string, now = Date.now()): RateLimitResult {
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { ok: true, retryAfterSeconds: Math.ceil(this.windowMs / 1000) };
    }
    current.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    if (current.count > this.limit) return { ok: false, retryAfterSeconds };
    return { ok: true, retryAfterSeconds };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export function createAuthRateLimiters() {
  return {
    register: new RateLimiter(5, 15 * 60 * 1000),
    login: new RateLimiter(10, 15 * 60 * 1000),
    invite: new RateLimiter(10, 15 * 60 * 1000),
  };
}
