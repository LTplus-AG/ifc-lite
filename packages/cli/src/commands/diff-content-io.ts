/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * File-level I/O for `ifc-lite diff --by-content`: reading the two input
 * models (and unwrapping a possible `.ifcZIP` container), and refusing to run
 * at all when an output path would overwrite one of them. Split out of
 * `diff-content.ts` for size.
 */

import { unwrapIfcZipView } from '@ifc-lite/parser';
import { fatal } from '../output.js';
import { localModelPath, ModelInputError, openModelInput } from '../model-input.js';
import { guardOutputs, isSameFile } from '../same-file.js';

/**
 * Refuse to run at all if `--identity-out` names one of the two input models.
 *
 * The sidecar is a JSON document. Writing it over an IFC file destroys the
 * user's model, and a mistyped or shell-completed path is all it takes — the
 * two arguments right before it are IFC paths. So this is checked first, and
 * the command exits without reading, comparing, or writing anything.
 *
 * `isSameFile` decides; see its doc for how links and missing paths are judged.
 *
 * `--identity-in` and `--identity-out` naming the SAME sidecar is not checked
 * here, because that is the carry-forward workflow this feature is built around
 * (read the accepted claims, write back the ones that still held).
 */
export function refuseOverwritingAnInput(options: {
  basePath: string;
  headPath: string;
  identityIn?: string;
  lineageIn?: string;
  accept?: string;
  identityOut?: string;
  lineageOut?: string;
}): void {
  // Only the corresponding -in file is carried forward. --accept is a
  // reviewed input to lineage and its claims do not feed --identity-out.
  guardOutputs([options.identityIn, options.accept], { '--lineage-out': options.lineageOut });
  guardOutputs([options.lineageIn, options.accept], { '--identity-out': options.identityOut });
  guardOutputs([], { '--identity-out': options.identityOut, '--lineage-out': options.lineageOut });
  for (const [flag, target] of [
    ['--identity-out', options.identityOut],
    ['--lineage-out', options.lineageOut],
  ] as const) {
    if (target === undefined) continue;
    for (const [label, input] of [
      ['base model', options.basePath],
      ['head model', options.headPath],
    ] as const) {
      if (!localModelPath(input) || !isSameFile(target, input)) continue;
      fatal(
        `${flag} ${target} is the ${label} (${input}). ` +
          'Writing there would overwrite the input file.',
      );
    }
  }
}

/**
 * Read one of the two input models (a path or an `oci://` reference),
 * reporting a missing or unreadable one the way the rest of the command
 * reports problems rather than throwing a raw `ENOENT` stack at the user — the
 * same treatment `readVerifiedSidecar` gives the sidecar.
 */
export async function readModel(path: string): Promise<Uint8Array> {
  try {
    return (await openModelInput(path)).bytes;
  } catch (error) {
    if (error instanceof ModelInputError) return fatal(error.message);
    return fatal(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

/**
 * Unwrap a possible `.ifcZIP` container into its STEP bytes, reporting a
 * corrupt zip the way the rest of the command reports problems (see
 * {@link readModel}) rather than throwing a raw error. Ordinary `.ifc` bytes
 * pass through unchanged (cheap magic-byte check — `unwrapIfcZipView`).
 *
 * Called once per file and the result reused by both the parser and (when
 * `--geometry` runs) the wasm mesh pass — passing the ORIGINAL, possibly
 * zipped bytes to the mesh pass would feed it a zip container instead of STEP
 * text (issue #4956 review).
 */
export async function unwrapModel(bytes: Uint8Array, label: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await unwrapIfcZipView(bytes));
  } catch (error) {
    return fatal(`Cannot read ${label}: ${(error as Error).message}`);
  }
}
