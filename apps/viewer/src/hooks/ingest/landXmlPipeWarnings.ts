/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LandXmlTinDocument } from './landXmlSemantics.js';
import type { LandXmlWarning } from './landXmlWarnings.js';

const MAX_PIPE_REFUSAL_WARNINGS = 1_000;

/** Preserve bounded parser diagnostics so a refused pipe is explainable in the UI. */
export function pipeRefusalWarnings(document: LandXmlTinDocument): LandXmlWarning[] {
  const warnings: LandXmlWarning[] = [];
  const seen = new Set<string>();
  for (const refusal of document.pipeNetworks?.refusals ?? []) {
    const { code, sourcePath: path, sourceId: id, message: reason } = refusal;
    const same = JSON.stringify([code, path, id, reason]);
    if (seen.has(same)) continue;
    seen.add(same);
    warnings.push({ kind: 'pipeRefused', code, path, id, reason });
    if (warnings.length === MAX_PIPE_REFUSAL_WARNINGS) break;
  }
  return warnings;
}
