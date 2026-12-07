import { Injectable } from '@nestjs/common';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Small in-memory fixed-window rate limiter used for per-user limits that the
 * IP-based global ThrottlerGuard cannot express (the throttler runs before the
 * request user is resolved). Not distributed: it guards a single process, which
 * matches the in-memory demo/abuse-protection threat model.
 */
@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  /**
   * Records one attempt for `key`. Returns whether it is still within `limit`
   * attempts per `windowMs` window.
   */
  consume(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitDecision {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= nowMs) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.buckets.clear();
  }
}
