/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Response parsing and rate-limit detection shared by the GitHub client. */

const SECONDARY_DEFAULT_WAIT_MS = 60 * 1000;

export interface RateLimitSignal {
  kind: 'primary' | 'secondary';
  waitMs: number;
}

export function rateLimitSignal(res: Response, body: unknown, nowMs: number, attempt: number): RateLimitSignal | undefined {
  if (res.status !== 403 && res.status !== 429) return undefined;
  const retryAfter = Number(res.headers.get('retry-after'));
  if (res.headers.get('retry-after') !== null && Number.isFinite(retryAfter)) {
    return { kind: 'secondary', waitMs: Math.max(0, retryAfter) * 1000 };
  }
  if (res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const waitMs = Number.isFinite(reset) ? Math.max(0, reset * 1000 - nowMs) + 1000 : SECONDARY_DEFAULT_WAIT_MS;
    return { kind: 'primary', waitMs };
  }
  if (/secondary rate limit|abuse/i.test(messageOf(body) ?? '')) {
    return { kind: 'secondary', waitMs: SECONDARY_DEFAULT_WAIT_MS * 2 ** attempt };
  }
  return undefined;
}

export function backoffMs(attempt: number): number {
  return 1000 * 2 ** attempt;
}

export function parseJson(text: string): unknown {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    // Non-JSON bodies (HTML error pages) are kept as text for the error message.
    if (error instanceof SyntaxError) return text;
    throw error;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function messageOf(body: unknown): string | undefined {
  if (isRecord(body) && typeof body.message === 'string') return body.message;
  if (typeof body === 'string' && body.length > 0) return body.slice(0, 200);
  return undefined;
}

export function nextLink(link: string | null, apiBase: string): string | undefined {
  if (!link) return undefined;
  for (const part of link.split(',')) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (match) return match[1].startsWith(apiBase) ? match[1] : undefined;
  }
  return undefined;
}
