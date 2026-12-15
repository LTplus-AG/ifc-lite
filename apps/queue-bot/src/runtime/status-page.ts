/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `/status`: JSON by default (what `scripts/grok-bot/check-kill-switch.sh`
 * reads with plain `curl`), HTML for a browser. The repository is public and
 * so is this page: it shows queue state only, never configuration values.
 *
 * `grokManagerEnabled` is the Worker's half of the kill switch. It is true
 * only when all of these hold, so every unknown reads as "halt":
 * - `GROK_MANAGER_ENABLED` is exactly `true` in the Worker environment;
 * - no maintainer halted Grok through `/control grok-halt`;
 * - the last tick succeeded, less than 10 minutes ago;
 * - that tick read `GROK_BOT_KILL_SWITCH` as `off` and found no open
 *   `grok-bot:halt` item.
 */

import type { Millis } from '../core/world.js';
import type { Overrides, StatusSnapshot } from './state.js';

export const STATUS_FRESH_MS = 10 * 60 * 1000;

export interface StatusInput {
  snapshot: StatusSnapshot | null;
  overrides: Overrides;
  envGrokEnabled: boolean;
  configured: boolean;
  repo: string;
  now: Millis;
}

export interface StatusBody {
  grokManagerEnabled: boolean;
  grokHaltReasons: string[];
  repo: string;
  configured: boolean;
  queueEnabled: boolean | null;
  pause: StatusSnapshot['pause'] | null;
  lastTick: { at: Millis; ageSeconds: number; ok: boolean; error: string | null; failingSince: Millis | null; requests: number; actions: number; shadowed: number } | null;
  baseSha: string | null;
  batches: StatusSnapshot['batches'];
  prs: Array<{ pr: number; status: string; title: string }>;
}

export function statusBody(input: StatusInput): StatusBody {
  const { snapshot: s, now } = input;
  const reasons: string[] = [];
  if (!input.configured) reasons.push('Worker not configured');
  if (!input.envGrokEnabled) reasons.push('GROK_MANAGER_ENABLED is not "true"');
  if (input.overrides.grokHalted) reasons.push('halted through /control');
  if (!s) reasons.push('no tick yet');
  else {
    if (!s.ok) reasons.push('last tick failed');
    if (now - s.at > STATUS_FRESH_MS) reasons.push('last tick is stale');
    const kill = s.switches?.grokKill ?? 'unknown';
    if (kill !== 'off') reasons.push(`GROK_BOT_KILL_SWITCH / grok-bot:halt reads ${kill}`);
  }
  return {
    grokManagerEnabled: reasons.length === 0,
    grokHaltReasons: reasons,
    repo: input.repo,
    configured: input.configured,
    queueEnabled: s?.switches?.queueEnabled ?? null,
    pause: s?.pause ?? null,
    lastTick: s
      ? { at: s.at, ageSeconds: Math.max(0, Math.round((now - s.at) / 1000)), ok: s.ok, error: s.error, failingSince: s.failingSince ?? null, requests: s.requests, actions: s.actions, shadowed: s.shadowed }
      : null,
    baseSha: s?.baseSha ?? null,
    batches: s?.batches ?? [],
    prs: Object.entries(s?.checks ?? {})
      .map(([pr, c]) => ({ pr: Number(pr), status: c.status, title: c.title }))
      .sort((a, b) => a.pr - b.pr),
  };
}

export function wantsHtml(req: Request): boolean {
  const url = new URL(req.url);
  if (url.searchParams.get('format') === 'json') return false;
  if (url.searchParams.get('format') === 'html') return true;
  return (req.headers.get('accept') ?? '').includes('text/html');
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

export function statusResponse(req: Request, body: StatusBody): Response {
  const headers = { 'cache-control': 'no-store' };
  if (!wantsHtml(req)) return Response.json(body, { headers });
  return new Response(renderHtml(body), { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

function renderHtml(b: StatusBody): string {
  const e = escapeHtml;
  const row = (k: string, v: string) => `<tr><th>${e(k)}</th><td>${v}</td></tr>`;
  const tick = b.lastTick
    ? `${b.lastTick.ok ? 'ok' : `failed${b.lastTick.failingSince === null ? '' : ` (every tick since ${new Date(b.lastTick.failingSince).toISOString()})`}: ${e(b.lastTick.error ?? '')}`}, ${b.lastTick.ageSeconds}s ago, ${b.lastTick.requests} requests, ${b.lastTick.actions} actions (${b.lastTick.shadowed} shadowed)`
    : 'none yet';
  const batches = b.batches.length
    ? b.batches.map((x) => `<li><code>${e(x.ref)}</code> ${e(x.status)}: #${x.prs.join(', #')}</li>`).join('')
    : '<li>none</li>';
  const prs = b.prs.length ? b.prs.map((p) => `<tr><td>#${p.pr}</td><td>${e(p.status)}</td><td>${e(p.title)}</td></tr>`).join('') : '<tr><td colspan="3">none</td></tr>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Merge queue status</title>
<style>
:root{--bg:#fff;--fg:#1b1f24;--muted:#57606a;--line:#d0d7de}
@media (prefers-color-scheme: dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#8d96a0;--line:#30363d}}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:56rem;padding:16px}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:500;width:14rem}code{font-size:13px}
</style></head><body>
<h1>Merge queue: ${e(b.repo)}</h1>
<table>
${row('Queue', b.queueEnabled === null ? 'unknown' : b.queueEnabled ? 'enabled' : 'report-only (shadow)')}
${row('Safety pause', b.pause?.safety ? `${e(b.pause.safety.cause)}: ${e(b.pause.safety.reason)}` : 'no')}
${row('Manual pause', b.pause?.manual ? e(b.pause.manual.reason) : 'no')}
${row('Grok manager', b.grokManagerEnabled ? 'enabled' : `halted (${e(b.grokHaltReasons.join('; '))})`)}
${row('Last tick', tick)}
${row('main', b.baseSha ? `<code>${e(b.baseSha.slice(0, 12))}</code>` : 'unknown')}
</table>
<h2>Batches</h2><ul>${batches}</ul>
<h2>Pull requests</h2><table><tr><th>PR</th><th>State</th><th>Queue check</th></tr>${prs}</table>
<p style="color:var(--muted)">JSON: <code>?format=json</code></p>
</body></html>`;
}
