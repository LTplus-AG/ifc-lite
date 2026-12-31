/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which paths belong to this repository, for helpers that must stay out of it. */

import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));

/**
 * The path from the repository root, or null when `path` is outside it. Links
 * are followed. The file itself may be missing; its directory may not, and a
 * link to a missing file throws, since where it leads cannot be checked.
 */
export function pathInRepository(path) {
  const full = resolve(path);
  const exists = lstatSync(full, { throwIfNoEntry: false }) !== undefined;
  const real = exists ? realpathSync(full) : join(realpathSync(dirname(full)), basename(full));
  const inside = relative(ROOT, real);
  return inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? null : inside;
}
