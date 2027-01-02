/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard the workspace dev/test profile debuginfo budget and server dev-dep
 * feature diet:
 * - `[profile.dev]` keeps `debug = "line-tables-only"` for workspace file:line
 *   backtraces (inherited by `[profile.test]`).
 * - `[profile.dev.package."*"]` sets `debug = 0` to strip third-party DWARF
 *   bloat from `target/debug` and CI Cargo caches.
 * - `apps/server/Cargo.toml` declares `criterion` with `default-features = false`
 *   and without `html_reports` or `plotters`, keeping plotting crates out of
 *   every workspace test and clippy build.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Strip `# ...` comments outside quoted strings. */
function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

/** Parse a scalar, string array, or single-line inline table TOML value. */
function parseTomlValue(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((item) => parseTomlValue(item));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj = {};
    const inner = s.slice(1, -1).trim();
    if (!inner) return obj;
    for (const pair of splitTopLevel(inner, ',')) {
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim().replace(/^["']|["']$/g, '');
      obj[key] = parseTomlValue(pair.slice(eq + 1));
    }
    return obj;
  }
  return s;
}

/** Split a TOML list/table body on `sep` at nesting depth 0 outside strings. */
function splitTopLevel(text, sep) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (ch === sep && depth === 0) {
      const part = text.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/** Parse a Cargo.toml into a map of `[table.header]` -> `{ key: value }`. */
function parseCargoTables(text) {
  const tables = new Map();
  let current = '';
  tables.set(current, {});
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith('[') && line.endsWith(']') && !line.startsWith('[[')) {
      current = line.slice(1, -1).trim();
      if (!tables.has(current)) tables.set(current, {});
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().replace(/^["']|["']$/g, '');
    const value = parseTomlValue(line.slice(eq + 1));
    tables.get(current)[key] = value;
  }
  return tables;
}

test('workspace Cargo.toml trims dev/test debuginfo without touching release or WASM profiles', () => {
  const tables = parseCargoTables(readFileSync(join(REPO_ROOT, 'Cargo.toml'), 'utf8'));

  const devProfile = tables.get('profile.dev');
  assert.ok(devProfile, 'root Cargo.toml must define [profile.dev]');
  assert.equal(
    devProfile.debug,
    'line-tables-only',
    '[profile.dev] must use debug = "line-tables-only" so workspace backtraces keep file:line without full DWARF',
  );

  const devDepsProfile = tables.get('profile.dev.package."*"');
  assert.ok(devDepsProfile, 'root Cargo.toml must define [profile.dev.package."*"]');
  assert.equal(
    devDepsProfile.debug,
    0,
    '[profile.dev.package."*"] must set debug = 0 to strip third-party DWARF from target/debug and CI caches',
  );

  // Release and WASM profiles stay intact.
  const releaseProfile = tables.get('profile.release');
  assert.equal(releaseProfile?.opt_level ?? releaseProfile?.['opt-level'], 3);
  assert.equal(releaseProfile?.lto, true);
  assert.equal(releaseProfile?.strip, true);
  assert.equal(releaseProfile?.debug, undefined);
});

test('apps/server/Cargo.toml keeps criterion slim without html_reports or plotters', () => {
  const tables = parseCargoTables(readFileSync(join(REPO_ROOT, 'apps/server/Cargo.toml'), 'utf8'));

  const devDeps = tables.get('dev-dependencies');
  assert.ok(devDeps, 'apps/server/Cargo.toml must define [dev-dependencies]');

  const criterion = devDeps.criterion;
  assert.equal(typeof criterion, 'object', 'criterion must be declared as an inline table disabling default features');
  assert.equal(
    criterion['default-features'],
    false,
    'criterion must set default-features = false so plotters is not pulled into workspace test/clippy builds',
  );

  const features = Array.isArray(criterion.features) ? criterion.features : [];
  assert.equal(features.includes('html_reports'), false, 'criterion must not enable html_reports');
  assert.equal(features.includes('plotters'), false, 'criterion must not enable plotters');
});
