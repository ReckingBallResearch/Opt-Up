// Shared HTTP helper with timeouts, latency stats and a tiny TTL cache.
export interface ProviderStat {
  calls: number;
  errors: number;
  lastLatencyMs?: number;
  avgLatencyMs?: number;
  lastError?: string;
  lastOkAt?: number;
}

export const stats: Record<string, ProviderStat> = {};

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

export async function getJson<T = unknown>(provider: string, url: string, headers: Record<string, string> = {}, timeoutMs = 10_000): Promise<T> {
  const s = (stats[provider] ??= { calls: 0, errors: 0 });
  const t0 = performance.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  s.calls++;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: ctl.signal });
    const ms = performance.now() - t0;
    s.lastLatencyMs = Math.round(ms);
    s.avgLatencyMs = Math.round(s.avgLatencyMs ? s.avgLatencyMs * 0.8 + ms * 0.2 : ms);
    const text = await res.text();
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}: ${text.slice(0, 160)}`);
    s.lastOkAt = Date.now();
    return JSON.parse(text) as T;
  } catch (e) {
    s.errors++;
    s.lastError = (e as Error).message.slice(0, 200);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const cache = new Map<string, { at: number; ttl: number; v: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < c.ttl) return c.v as T;
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const p = fn()
    .then((v) => {
      cache.set(key, { at: Date.now(), ttl: ttlMs, v });
      return v;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Token-bucket limiter: queues calls so at most `perMinute` start in any rolling minute. */
export class RateLimiter {
  private stamps: number[] = [];
  private queue: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  constructor(public perMinute: number) {}
  get queued() { return this.queue.length; }
  schedule<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => fn().then(resolve, reject));
      this.pump();
    });
  }
  private pump() {
    if (this.timer) return;
    const now = Date.now();
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    while (this.queue.length && this.stamps.length < this.perMinute) {
      this.stamps.push(Date.now());
      this.queue.shift()!();
    }
    if (this.queue.length) {
      const wait = 60_000 - (now - this.stamps[0]) + 50;
      this.timer = setTimeout(() => { this.timer = null; this.pump(); }, Math.max(50, wait));
    }
  }
}

export function num(s: unknown): number | undefined {
  if (s === null || s === undefined) return undefined;
  if (typeof s === 'number') return isFinite(s) ? s : undefined;
  const t = String(s).replace(/[$,%\s]/g, '');
  if (!t || t === '--' || t === 'N/A') return undefined;
  const n = Number(t);
  return isFinite(n) ? n : undefined;
}
