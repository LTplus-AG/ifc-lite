/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { parseDataset, type LcaDataset } from '../src/index.js';

/** Parse a JSON file relative to this test directory. */
export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

/** Raw synthetic document: KBOB-shaped names and codes, invented factors. */
export function syntheticJson(): Record<string, unknown> {
  return readJson('./fixtures/synthetic-kbob.json') as Record<string, unknown>;
}

export function synthetic(): LcaDataset {
  return parseDataset(syntheticJson());
}

export function material(dataset: LcaDataset, code: string) {
  const m = dataset.materials.find((x) => x.code === code);
  if (!m) throw new Error(`fixture has no ${code}`);
  return m;
}
