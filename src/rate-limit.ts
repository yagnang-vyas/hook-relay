const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

function hextets(part: string): string[] {
  if (part === '') return [];
  const groups = part.split(':');
  const last = groups.at(-1) ?? '';
  const octets = last.split('.').map(Number);
  if (octets.length === 4 && octets.every((o) => Number.isInteger(o) && o >= 0 && o <= 255)) {
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    groups.splice(-1, 1, ((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
  }
  return groups;
}

/** Limiter key for a client address: IPv4 as is, IPv6 reduced to its /64 network. */
export function clientKey(ip: string): string {
  const mapped = MAPPED_IPV4.exec(ip);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (!ip.includes(':')) return ip;
  const [head = '', tail, ...rest] = ip.split('%')[0]!.split('::');
  const headGroups = hextets(head);
  const tailGroups = hextets(tail ?? '');
  const missing = 8 - headGroups.length - tailGroups.length;
  const groups =
    tail === undefined
      ? headGroups
      : [...headGroups, ...Array<string>(Math.max(missing, 0)).fill('0'), ...tailGroups];
  if (rest.length > 0 || groups.length !== 8) return ip;
  const prefix = groups.slice(0, 4).map((g) => Number.parseInt(g, 16));
  if (prefix.some((n) => Number.isNaN(n) || n > 0xffff)) return ip;
  return `${prefix.map((n) => n.toString(16)).join(':')}::/64`;
}

export interface FailureLimiterOptions {
  maxFailures: number;
  windowMs: number;
  /** Upper bound on tracked clients; room is made by dropping expired, then unblocked, entries. */
  maxKeys?: number;
  now?: () => number;
}

interface Entry {
  failures: number;
  resetAt: number;
}

const DEFAULT_MAX_KEYS = 10_000;

/**
 * Fixed-window counter of failed attempts per key. A key is blocked once it has recorded
 * `maxFailures` failures and stays blocked until its window, which starts at the first failure, ends.
 */
export class FailureLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: FailureLimiterOptions) {
    this.maxFailures = options.maxFailures;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    this.now = options.now ?? Date.now;
  }

  /** Seconds until the key may try again, or 0 when it is not blocked. */
  retryAfterSeconds(key: string): number {
    const entry = this.live(key);
    if (entry === undefined || entry.failures < this.maxFailures) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - this.now()) / 1000));
  }

  recordFailure(key: string): void {
    const entry = this.live(key);
    if (entry !== undefined) {
      entry.failures += 1;
      return;
    }
    if (!this.makeRoom()) return;
    this.entries.set(key, { failures: 1, resetAt: this.now() + this.windowMs });
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private live(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.resetAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /**
   * Frees a slot when the table is full: expired entries go first, then the oldest entries that
   * are not blocked. A blocked entry is never evicted. Returns false when every tracked key is
   * blocked, in which case new keys are not tracked (they still get a normal 401).
   */
  private makeRoom(): boolean {
    if (this.entries.size < this.maxKeys) return true;
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
    // Map iteration follows insertion order, so the first keys are the oldest windows.
    for (const [key, entry] of this.entries) {
      if (this.entries.size < this.maxKeys) break;
      if (entry.failures < this.maxFailures) this.entries.delete(key);
    }
    return this.entries.size < this.maxKeys;
  }
}
