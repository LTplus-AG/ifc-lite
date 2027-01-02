/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the script tests under `scripts/` read from disk, in the two kinds that
 * are legitimate: what a script under test WROTE, and data the scripts ship
 * with and take as input.
 *
 * It is not a way to read source. `readArtifact` refuses a path inside the
 * repository, and `shippedJson` takes only JSON, so a test that wants to check
 * the text of a script or a workflow gets no help here. Run the script, or run
 * the workflow's steps with workflow-lane.mjs.
 *
 * Node builtins only: three workflows run these tests without installing.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expandJobNames } from '../../lib/pr-review-signal.mjs';
import { pathInRepository, ROOT } from './repository-path.mjs';

/** The text of a file the script under test wrote, outside the repository. */
export function readArtifact(path) {
  const inside = pathInRepository(path);
  if (inside !== null) {
    throw new Error(`${inside} is part of the repository, not something a script under test wrote.`);
  }
  return readFileSync(path, 'utf8');
}

export const readJsonArtifact = (path) => JSON.parse(readArtifact(path));

/** A JSON file the repository ships as data, by its path from the root. A fresh object every time. */
export function shippedJson(path) {
  if (!path.endsWith('.json')) throw new Error(`${path} is not JSON data.`);
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
}

/** The rubric the lane sends to the model: input to the prompt builder. */
export const shippedRubric = () => readFileSync(join(ROOT, 'scripts/review/rubric.md'), 'utf8');

/** The lane names the signal gate itself derives from test.yml. */
export const shippedLanes = ({ exclude }) =>
  expandJobNames(readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8'), { exclude });
