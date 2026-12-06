/**
 * Fixed-window per-socket event rate limiter to prevent signaling flooding.
 */
export class SocketRateLimiter {
  private readonly windows = new Map<string, { count: number; resetAtMs: number }>();

  consume(socketId: string, maxEvents: number, windowMs: number, nowMs = Date.now()): boolean {
    const existing = this.windows.get(socketId);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.windows.set(socketId, { count: 1, resetAtMs: nowMs + windowMs });
      return true;
    }

    if (existing.count >= maxEvents) {
      return false;
    }

    existing.count += 1;
    return true;
  }

  clear(socketId: string): void {
    this.windows.delete(socketId);
  }

  clearAll(): void {
    this.windows.clear();
  }
}
