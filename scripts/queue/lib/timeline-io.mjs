/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads and writes replay timelines; a `.gz` path is gzip-compressed (the recorded week is ~1.7 MB raw). */

import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

export const DEFAULT_TIMELINE = 'apps/queue-bot/test/replay/week-2026-11-24.json.gz';

export function readTimeline(path) {
  const buf = readFileSync(path);
  return JSON.parse((path.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'));
}

export function writeTimeline(path, timeline) {
  const text = `${JSON.stringify(timeline)}\n`;
  writeFileSync(path, path.endsWith('.gz') ? gzipSync(text, { level: 9 }) : text);
}
