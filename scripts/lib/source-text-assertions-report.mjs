/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Diagnostic reporting for `scripts/check-source-text-assertions.mjs` (#2434, #3664, #13376).
 * Split out so the main gate stays under the 400-line module-size limit without altering
 * any emitted messages, remedies, or exit behaviour.
 */

/**
 * Prints every count/scan violation for the source-text-assertions ratchet.
 * @param {{
 *   offenders: string[],
 *   deadMarkers: string[],
 *   staleAllowlistEntries: Set<string>,
 *   allowlistSize: number,
 *   ceiling: number,
 * }} findings
 * @returns {boolean} true if any check failed
 */
export function reportFindings({ offenders, deadMarkers, staleAllowlistEntries, allowlistSize, ceiling }) {
  let failed = false;

  if (offenders.length > 0) {
    failed = true;
    console.error('\nSource-text assertions found in NEW test files:\n');
    for (const file of offenders) console.error(`  ${file}`);
    console.error(`
These read a source file and assert on its text. That certifies a string
exists, not that the code works — it passes while the behaviour is broken.

Write a behavioural test instead. For viewer components the harness is ready:

  import '@/test/setup-dom.js';
  import { installLayout } from '@/test/dom-layout.js';
  installLayout();                       // only if the component virtualizes
  import { render, click, advance, cleanup } from '@/test/render.js';
  import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

  useViewerStore.setState({ ...fixtureModels(fixtureModel('m')) });
  const ui = render(<YourComponent />);
  click(/* the thing a user clicks */);
  assert.equal(useViewerStore.getState().somethingObservable, expected);

See AGENTS.md ("Testing a viewer component") and
apps/viewer/src/components/viewer/SearchModal.filter.wiring.test.tsx.

If the behavioural version is genuinely out of reach, add the file to
scripts/source-text-assertion-allowlist.txt WITH a one-line reason.

If the assertion is an ANCHOR GUARD -- asserting the anchor exists before a
mutation is built on it, so a mutation that silently stops applying cannot
leave the test asserting nothing -- mark that line instead:

  // @source-text-assertion-ok mutation anchor guard, not a subject assertion
  assert.ok(source.includes(anchor), \`anchor drifted: \${anchor}\`);

Marked sites stay named in this check's output; they are not exemptions in
the dark.
`);
  }

  if (deadMarkers.length > 0) {
    failed = true;
    console.error('\n@source-text-assertion-ok markers that excuse nothing:\n');
    for (const site of deadMarkers) console.error(`  ${site}`);
    console.error(`
Either the marker has no reason after it, or the assertion it excused is gone
or moved. A marker sits on the assertion's own line or above it, and an
assertion wrapped over several lines counts as one: the marker may sit above
the line the assertion STARTS on, which is where this message shows it.
`);
  }

  if (staleAllowlistEntries.size > 0) {
    failed = true;
    console.error('\nAllowlisted files that no longer contain a source-text assertion:\n');
    for (const file of staleAllowlistEntries) console.error(`  ${file}`);
    console.error(`
Converted, or deleted. Either way remove the line from
scripts/source-text-assertion-allowlist.txt — the allowlist only ratchets down.
`);
  }

  if (allowlistSize > ceiling) {
    failed = true;
    console.error(`
The allowlist has ${allowlistSize} entries but the recorded ceiling is ${ceiling}.

Adding a row is a deliberate loosening of this gate, so it must be visible in
review: raise ALLOWLIST_CEILING in scripts/check-source-text-assertions.mjs in
the SAME commit, and say in the PR why the behavioural test is out of reach.
`);
  } else if (allowlistSize < ceiling) {
    failed = true;
    console.error(`
The allowlist is down to ${allowlistSize} entries but the ceiling still reads ${ceiling}.

Lower ALLOWLIST_CEILING to ${allowlistSize} in scripts/check-source-text-assertions.mjs
so the ceiling keeps stating the real number. Slack in a ratchet is how it stops
ratcheting.
`);
  }

  return failed;
}

/**
 * Prints the identity-check failure when new allowlist entries lack a matching ceiling raise (#3664).
 * @param {string[]} newEntries
 * @param {{ ref: string, sha: string }} base
 */
export function reportNewEntries(newEntries, base) {
  console.error(
    `\nNew allowlist entries not present at the merge base (${base.ref} @ ${base.sha.slice(0, 9)}):\n`
  );
  for (const entry of newEntries) console.error(`  ${entry}`);
  console.error(`
An entry that was not in the allowlist at the merge base is a NEW exemption
from this gate, even when another row was removed in the same change and the
total count did not move. Counting only the size lets a swap grandfather a
brand-new violation invisibly (#3664).

Land the removal and the addition as separate changes: lower ALLOWLIST_CEILING
when you remove a row, and raise it -- by itself, with its own reason --
when you add one. A change that does both at once cannot pass this check by
construction, because the ceiling cannot simultaneously satisfy "must equal
the new total exactly" and "must have room for ${newEntries.length} new
${newEntries.length === 1 ? 'entry' : 'entries'}" unless nothing was removed alongside it.
`);
}
