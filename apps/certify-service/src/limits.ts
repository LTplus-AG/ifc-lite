/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Per-client rate limit and a bounded job queue. Both live in memory. */

import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';
import { HttpError } from './errors.js';

/** The address to limit. One IPv6 customer has a whole /64, so the limit covers that. */
export function clientKey(request: IncomingMessage, proxyHops: number): string {
  let address = request.socket.remoteAddress ?? 'unknown';
  if (proxyHops > 0) {
    // Each proxy appends the address it saw. Entries further left come from the client and can be forged.
    const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',').map(part => part.trim()).filter(Boolean);
    address = forwarded.at(-proxyHops) ?? address;
  }
  address = address.replace(/^::ffff:(?=\d+\.)/, '');
  if (!isIPv6(address)) return address;
  const [head, tail] = address.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    while (groups.length + end.length < 8) groups.push('0');
    groups.push(...end);
  }
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':');
}

export class RateLimiter {
  private readonly windows = new Map<string, { start: number; used: number }>();
  private lastSweep = 0;

  constructor(private readonly options: { requests: number; windowMs: number }, private readonly now: () => number = Date.now) {}

  take(key: string): void {
    const now = this.now();
    const { requests, windowMs } = this.options;
    if (now - this.lastSweep > windowMs) {
      this.lastSweep = now;
      for (const [name, { start }] of this.windows) if (now - start >= windowMs) this.windows.delete(name);
    }
    let window = this.windows.get(key);
    if (!window || now - window.start >= windowMs) this.windows.set(key, window = { start: now, used: 0 });
    if (++window.used > requests) {
      const seconds = Math.max(1, Math.ceil((window.start + windowMs - now) / 1000));
      throw new HttpError(429, 'rate-limited', `Too many requests. Try again in ${seconds} s.`, { 'Retry-After': String(seconds) });
    }
  }
}

/** Runs `concurrency` jobs at a time. Admission comes first, so the uploads held in memory are bounded too. */
export class JobQueue {
  private admitted = 0;
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly concurrency: number, private readonly maxQueued: number) {}

  /** Reserves a place. Call the result exactly once to give it back. */
  admit(): () => void {
    if (this.admitted >= this.concurrency + this.maxQueued) throw new HttpError(503, 'busy', 'All checkers are busy. Try again shortly.', { 'Retry-After': '10' });
    this.admitted++;
    return () => { this.admitted--; };
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) await new Promise<void>(start => this.waiting.push(start));
    else this.running++;
    try {
      return await job();
    } finally {
      // The place passes to the next job, so `running` stays as it is.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
