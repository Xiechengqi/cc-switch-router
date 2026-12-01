/**
 * Monotonic estimate of the Router's clock, anchored on the
 * `x-router-server-time` header. Order deadlines are compared against this
 * instead of the browser clock, which may be skewed.
 */
export class ServerClock {
  private anchor: { server: number; monotonic: number } | null = null;
  update(header: string | null, sent: number, received: number) {
    const parsed = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(parsed) || received < sent) return;
    const estimate = parsed + Math.min((received - sent) / 2, 2000);
    this.anchor = { server: this.anchor ? Math.max(estimate, this.now(received)) : estimate, monotonic: received };
  }
  now(monotonic = performance.now(), fallback = Date.now()) {
    return this.anchor ? this.anchor.server + Math.max(0, monotonic - this.anchor.monotonic) : fallback;
  }
}
