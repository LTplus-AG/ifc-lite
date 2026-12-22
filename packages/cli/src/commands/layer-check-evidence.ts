/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { blake3Digest, type ProvenanceCheck } from '@ifc-lite/ifcx';
import { storeEvidence, type LayerStore } from './layer-store.js';

/**
 * Parse `--check <spec.ids>=<report.json>` flags into manifest evidence.
 *
 * The report must be the JSON written by `ifc-lite ids <model> <rules.ids>
 * --json`; pass/fail is derived from its summary — never asserted by the
 * caller — and both files are content-addressed so a registry (or a merge
 * reviewer) can verify the evidence byte-for-byte. In-process IDS
 * execution over the composed IFCX state is L3 roadmap work; until then
 * this is the one honest producer of `manifest.checks`.
 */
export function parseCheckEvidence(flags: readonly string[], store?: LayerStore): ProvenanceCheck[] {
  return flags.map((raw) => {
    const eq = raw.indexOf('=');
    if (eq <= 0 || eq === raw.length - 1) {
      throw new Error(`--check expects <spec.ids>=<report.json>, got "${raw}"`);
    }
    const specPath = raw.slice(0, eq);
    const reportPath = raw.slice(eq + 1);
    const specContent = readFileSync(specPath, 'utf-8');
    const reportContent = readFileSync(reportPath, 'utf-8');
    // Keep the evidence bytes, not just their digests: `layer push` uploads
    // them so reviewers can fetch the report behind a manifest check.
    if (store) {
      storeEvidence(store, specContent);
      storeEvidence(store, reportContent);
    }
    return {
      tool: '@ifc-lite/ids',
      spec: basename(specPath),
      specDigest: blake3Digest(specContent),
      result: checkResultOf(reportContent, reportPath),
      report: blake3Digest(reportContent),
    };
  });
}

/** Derive pass/fail from an `ifc-lite ids --json` report's summary. */
function checkResultOf(reportContent: string, label: string): 'pass' | 'fail' {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reportContent);
  } catch (err) {
    throw new Error(
      `Check report ${label} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const summary = (parsed as { summary?: { failedSpecifications?: unknown; totalSpecifications?: unknown } }).summary;
  const failed = summary?.failedSpecifications;
  if (typeof failed !== 'number') {
    throw new Error(
      `Check report ${label} has no summary.failedSpecifications — expected the JSON written by \`ifc-lite ids <model> <rules.ids> --json\``
    );
  }
  // A ruleset declaring zero specifications evaluated nothing (#5190):
  // recording it as a passing check would satisfy a `requiredChecks` policy
  // with no evidence behind it. `ifc-lite ids --json` exits 1 for it too.
  if (summary?.totalSpecifications === 0) {
    throw new Error(`Check report ${label} declares zero specifications — nothing was evaluated, so it is not evidence of a pass`);
  }
  return failed === 0 ? 'pass' : 'fail';
}
