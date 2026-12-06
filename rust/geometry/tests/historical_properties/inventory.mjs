/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Build a title-based candidate inventory independently of local Git depth.
 * Usage: node rust/geometry/tests/historical_properties/inventory.mjs [last-merged-day] > inventory.json
 * A title suggests an area and class. A reverse patch and a failing property
 * are required to establish coverage.
 */
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isMainEntry } from '../../../../scripts/lib/is-main-entry.mjs';

const repository = 'LTplus-AG/ifc-lite'; // Formerly louistrue/ifc-lite.
const firstDay = '2026-01-10';
const dayMs = 86_400_000;
const timestamp = (day) => Date.parse(day + 'T00:00:00Z');
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

const areas = [
  ['parser', /^(?:parser|step|grammar|decode|encoding)(?:\b|_)/i],
  ['core', /^(?:core|schema|units)(?:\b|_)/i],
  ['geometry', /^(?:geo(?:metry|ref)?|csg|kernel|mesh|triangulation|placement|clash)(?:\b|_)/i],
  ['processing', /^(?:processing|processor|adapter)(?:\b|_)/i],
  ['wasm', /^(?:wasm|bindings)(?:\b|_)/i],
  ['export', /^(?:export|ifc-export|step-export|writer)(?:\b|_)/i],
  ['ifcx', /^ifcx(?:\b|_)/i],
  ['renderer', /^(?:renderer|webgpu|render|pathtrac)(?:\b|_)/i],
  ['engine', /^(?:engine|server|cli|sdk)(?:\b|_)/i],
];

// Select the first specific mechanism mentioned in the title. Broad words
// such as "geometry" alone convey no independent cause.
const classes = [
  ['STEP string encoding', /escap|encoding|unicode|utf.?8|surrogate|latin.?1|iso.?8859|code.?page/i],
  ['STEP token boundaries', /\blex|token|whitespace|comment|delimiter|step string|semicolon|exponent|data section|scientific notation/i],
  ['Schema dispatch and attribute layout', /ifc2x3|ifc4x3|schema|express attribute|attr.*slot/i],
  ['Project units', /\bunits?\b|millimet[er]|centimet[er]|conversion.factor|radians?\b/i],
  ['Placement composition and coordinate frames', /placement|georeferenc|rotation|\brtc\b|coordinate.frame|transform/i],
  ['Boolean topology and openings', /\bcsg\b|boolean|opening|clip(ping)?\b|subtract|half.?space|coplanar|\bvoid(s|ed)?\b/i],
  ['Mesh normals and winding', /normal[s]?\b|winding|orientation|mirrored|backface/i],
  ['Profile and surface tessellation', /tessellat|triangulat|extrud|extrusion|profile|polycurve|\barc\b|spline|swept|face bound/i],
  ['Attribute value decoding', /attribute|decode|\b(null|omitted|derived|enumeration|aggregate)\b|prop(erty|erties)|quantity|typed value/i],
  ['Representation traversal', /mapped item|instanc|representation|shape aspect/i],
  ['Mesh indexing and upload', /\b(buffer|index|indices|vertex|vertices|upload|batching)\b/i],
  ['Serialization and round-trip', /serializ|round.trip|writer|write|export|lossless/i],
];

export function classify(title) {
  const fix = /^fix(?:\(([^)]+)\))?!?:?\s+(.+)$/i.exec(title);
  if (!fix) return undefined;
  const [, scope, description] = fix;
  const area = areas.find(([, pattern]) => pattern.test(scope ?? description))?.[0];
  if (!area) return undefined;
  return { area, class: classes.find(([, pattern]) => pattern.test(description))?.[0] ?? 'Needs patch review' };
}

async function search(start, end, page) {
  const query = `repo:${repository} is:pr is:merged in:title fix merged:${day(start)}..${day(end)}`;
  for (let attempt = 0; ; attempt++) {
    try {
      return JSON.parse(execFileSync('gh', [
        'api', '-X', 'GET', 'search/issues', '-f', `q=${query}`,
        '-f', 'sort=created', '-f', 'order=asc', '-F', 'per_page=100', '-F', `page=${page}`,
      ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch (error) {
      if (attempt >= 2 || !/rate.limit|secondary rate|HTTP 429/i.test(error.stderr ?? '')) throw error;
      await delay(61_000);
    }
  }
}

async function* getPullRequests(start, end) {
  const first = await search(start, end, 1);
  if (first.incomplete_results) throw new Error(`GitHub returned incomplete results for ${day(start)}..${day(end)}`);
  if (first.total_count > 1_000) {
    if (start === end) throw new Error(`Search limit exceeded for ${day(start)}`);
    const middle = start + Math.floor((end - start) / dayMs / 2) * dayMs;
    yield* getPullRequests(start, middle);
    yield* getPullRequests(middle + dayMs, end);
    return;
  }
  yield* first.items;
  for (let page = 2; page <= Math.ceil(first.total_count / 100); page++) {
    const result = await search(start, end, page);
    if (result.incomplete_results || result.total_count !== first.total_count || result.items.length === 0) {
      throw new Error(`GitHub results changed while reading ${day(start)}..${day(end)}`);
    }
    yield* result.items;
  }
}

async function main() {
  const through = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  if (process.argv.length > 3 || !/^\d{4}-\d{2}-\d{2}$/.test(through)
    || !Number.isFinite(timestamp(through)) || day(timestamp(through)) !== through || through < firstDay) {
    throw new Error('usage: node rust/geometry/tests/historical_properties/inventory.mjs [last-merged-day]');
  }
  const fixes = new Map();
  let matches = 0;
  for await (const { number, title, html_url: url } of getPullRequests(timestamp(firstDay), timestamp(through))) {
    matches++;
    const candidate = classify(title);
    if (candidate) fixes.set(number, { pr: number, ...candidate, title, url });
  }
  console.log(JSON.stringify({
    repository, through, titleSearchMatches: matches,
    fixes: [...fixes.values()].sort((left, right) => left.pr - right.pr),
  }, null, 2));
}

if (isMainEntry(import.meta.url)) await main();
