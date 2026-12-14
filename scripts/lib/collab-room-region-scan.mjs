/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The region scan behind `check-collab-room-model-target.mjs`: blank a
 * source's comments and string contents, delimit a brace-balanced
 * region by its opening text, and check that a region holds none of its banned
 * shapes and every required by-id call. The failure messages speak about room
 * models, so this belongs to that guard; the guard passes its own `fail`
 * collector and decides how to report.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Blank out comments and quoted-string contents so they can't desync or
 * falsely satisfy the region scan below, WITHOUT blanking real code.
 *
 * Template literals get the same treatment, but they need their own state:
 * the QUASI text (everything between backticks, outside `${...}`) is prose —
 * a backtick string can spell `roomStoreFor(get(), modelId)` with no real
 * call anywhere, which would satisfy the REQUIRED-call half of a check
 * vacuously — so quasi text is blanked exactly like a plain string. But an
 * `${...}` interpolation is a real, executable expression: it can itself
 * contain the BANNED shapes (`` `${get().activeModelId}` ``), so it must be
 * scanned as code, not blanked away — blanking it would open a hole in the
 * other half of the same check. So: blank the quasi text, recurse into `${…}`
 * as ordinary code (comments/strings/nested templates and all), and track
 * brace depth per-interpolation so a `{`/`}` inside `${ foo({a:1}) }` doesn't
 * get mistaken for the interpolation's own closing brace.
 */
function blankNoise(source) {
  let out = '';
  let i = 0;
  // Stack of open template-literal interpolations, each tracking the brace
  // depth opened INSIDE that interpolation (so nested `{`/`}` in real code
  // doesn't prematurely close it). Empty stack / top !== 'quasi' means "code".
  const stack = [];
  const inQuasi = () => stack.length > 0 && stack[stack.length - 1].mode === 'quasi';
  while (i < source.length) {
    if (inQuasi()) {
      const two = source.slice(i, i + 2);
      if (two === '${') {
        stack.push({ mode: 'code', depth: 0 });
        out += two;
        i += 2;
        continue;
      }
      if (source[i] === '`') {
        stack.pop();
        out += '`';
        i += 1;
        continue;
      }
      if (source[i] === '\\') {
        out += '  ';
        i += 2;
        continue;
      }
      out += source[i] === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // Code mode (top-level, or inside a `${...}` interpolation).
    const two = source.slice(i, i + 2);
    if (two === '//') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (two === '/*') {
      while (i < source.length && source.slice(i, i + 2) !== '*/') {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += '  ';
      i += 2;
      continue;
    }
    if (source[i] === "'" || source[i] === '"') {
      const quote = source[i];
      out += quote;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += quote;
      i += 1;
      continue;
    }
    if (source[i] === '`') {
      stack.push({ mode: 'quasi' });
      out += '`';
      i += 1;
      continue;
    }
    if (stack.length > 0) {
      // Inside a `${...}` interpolation: track this interpolation's own
      // brace depth so its real `{`/`}` code doesn't get miscounted as the
      // interpolation boundary.
      if (source[i] === '{') {
        stack[stack.length - 1].depth += 1;
      } else if (source[i] === '}') {
        const top = stack[stack.length - 1];
        if (top.depth > 0) {
          top.depth -= 1;
        } else {
          // Closes the interpolation itself; back to quasi mode (or another
          // interpolation/quasi frame further down the stack).
          stack.pop();
          out += '}';
          i += 1;
          continue;
        }
      }
    }
    out += source[i];
    i += 1;
  }
  return out;
}

/** Load a file once, comment/string-blanked, with a raw copy for line numbers. */
export function load(root, rel) {
  const raw = readFileSync(join(root, rel), 'utf8');
  return {
    rel,
    raw,
    clean: blankNoise(raw),
    lineOf(offset) {
      return raw.slice(0, offset).split('\n').length;
    },
  };
}

/**
 * Delimit a brace-balanced region starting at `marker`. Returns `null` after
 * recording the failure through `fail`, so a renamed region breaks the build
 * rather than quietly shrinking the scan to nothing.
 */
export function region(file, marker, label, fail) {
  const start = file.clean.indexOf(marker);
  if (start === -1) {
    fail([
      `${label}: could not find \`${marker.split('\n')[0]}\` in ${file.rel}.`,
      '',
      'The region this guard pins was renamed or removed, so nothing was checked.',
      'Re-point the guard at whatever replaced it.',
    ]);
    return null;
  }
  const bodyStart = file.clean.indexOf('{', start);
  if (bodyStart === -1) {
    fail([
      `${label}: no \`{\` after \`${marker.split('\n')[0]}\` in ${file.rel}.`,
      '',
      'Could not delimit the region, so nothing was checked.',
    ]);
    return null;
  }
  let depth = 0;
  for (let i = bodyStart; i < file.clean.length; i += 1) {
    if (file.clean[i] === '{') depth += 1;
    else if (file.clean[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          label,
          text: file.clean.slice(start, i + 1),
          offset: start,
          first: file.lineOf(start),
          last: file.lineOf(i),
          file,
        };
      }
    }
  }
  fail([
    `${label}: unbalanced braces after \`${marker.split('\n')[0]}\` in ${file.rel}.`,
    '',
    'Could not delimit the region, so nothing was checked.',
  ]);
  return null;
}

/**
 * A banned entry is either a plain substring, or `{ needle, exceptOn }` — the
 * same substring with a short list of receivers that are NOT the store.
 *
 * The exception list exists for exactly one shape: a member name that a LOCAL
 * also carries. `.geometryResult` is banned in the reconstruct region because
 * reading the ACTIVE model's meshes there is the defect; but that region's
 * freshly-parsed `payload` legitimately carries a `geometryResult` of its own,
 * and it is a parse result, not a store read. Naming the allowed RECEIVER (and
 * only within one region) keeps the ban bare — `const s = get(); s.geometryResult`
 * still trips it — which is the property the guard's check 2b relies on.
 *
 * Receivers are matched as whole identifiers, so `notPayload.geometryResult`
 * is not silently excused by an `exceptOn: ['payload']`.
 */
export function bannedHitsFor(reg, entry) {
  const needle = typeof entry === 'string' ? entry : entry.needle;
  const exceptOn = typeof entry === 'string' ? [] : (entry.exceptOn ?? []);
  const hits = [];
  let at = reg.text.indexOf(needle);
  while (at !== -1) {
    // The identifier immediately left of the leading `.`, if any.
    const before = reg.text.slice(0, at);
    const receiver = /([A-Za-z0-9_$]+)$/.exec(before)?.[1] ?? '';
    if (!exceptOn.includes(receiver)) {
      // Show a little of what precedes it, so `get().x` and `s.x` are told apart
      // in the report even though only the identifier drives `exceptOn`.
      const context = before.slice(-12).replace(/\s+/g, ' ').trimStart();
      hits.push(`${reg.file.rel}:${reg.file.lineOf(reg.offset + at)}: …${context}${needle}…`);
    }
    at = reg.text.indexOf(needle, at + 1);
  }
  return hits;
}

/**
 * The two halves of every check: the banned shapes must be absent, and at least
 * one by-id call must be present. The second half is what stops the first from
 * being satisfied by deleting the code. Failures go to `fail`.
 */
export function assertRegion(reg, { banned, required, consequence }, fail) {
  if (!reg) return;
  const hits = [];
  for (const entry of banned) {
    hits.push(...bannedHitsFor(reg, entry));
  }
  if (hits.length > 0) {
    fail([`${reg.label} resolves the room's model as the ACTIVE model:`, '', ...hits.map((h) => `  ${h}`), '', consequence]);
    return;
  }
  for (const needle of required) {
    if (!reg.text.includes(needle)) {
      fail([
        `${reg.label}: no \`${needle}\` in ${reg.file.rel}:${reg.first}-${reg.last}.`,
        '',
        'The region no longer routes through the by-id resolver, so "does not use',
        'the active model" is satisfied vacuously. Restore the call, or re-point',
        'this guard at whatever replaced it.',
      ]);
    }
  }
}
