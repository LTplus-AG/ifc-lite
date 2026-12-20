/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * check-module-size.mjs `--update`: re-record the allowlist from the measured
 * tree, scoped to the files this change touched unless `--all` says otherwise,
 * then exit on whether the gate is green against what was written.
 */

import { writeFileSync } from 'node:fs';
import { LIMIT, isExempt, evaluate, planUpdate, renderAllowlist } from './module-size-ratchet.mjs';
import { changedFilesWarned, describeBase } from './module-size-git.mjs';
import { SOURCE_RE } from './module-size-measure.mjs';

/**
 * Writes the re-recorded allowlist and returns whether the gate is STILL red
 * against it. `fail` must not return; it is called when nothing may be written.
 */
export function runUpdate({ root, searchDirs, allowlistPath, baseRef, all, allowRaise, files, allowlist, allowlistText, fail }) {
  // Scoped by default; `--all` is the deliberate act, so the annexation can
  // only happen when someone asked for it and said so in a PR.
  let changed = null;
  let scopeNote =
    'check-module-size: --all: re-recording EVERY row in the tree, ' +
    'including rows this change never touched.';
  if (!all) {
    const derived = changedFilesWarned(root, baseRef);
    if (derived.error !== undefined) {
      fail(
        `--update re-records only the files your change touched, and deriving those needs git.\n\n` +
          `  ${derived.error}\n\n` +
          `Run it at the top of a worktree with an \`origin/main\` or \`main\` base, or pass\n` +
          `--all for a deliberate repo-wide regenerate — which also re-records every stale\n` +
          `row in the tree, so it belongs in its own PR rather than bundled into yours.\n\n` +
          `Nothing was written.`,
      );
    }
    changed = derived.changed;
    // Report the population scoping can ACT on, not every changed path. A PR
    // touching a lockfile, some docs and one module was printing "scoped to 200
    // changed file(s)" next to "0 lowered, 0 removed", which reads as the
    // scoping having silently done nothing.
    const actionable = [...changed].filter(
      (rel) => SOURCE_RE.test(rel) && !isExempt(rel) && searchDirs.some((d) => rel.startsWith(`${d}/`)),
    ).length;
    scopeNote =
      `check-module-size: scoped to ${actionable} changed module(s) ` +
      `(of ${changed.size} changed path(s)) vs ${describeBase(derived.base)}; ` +
      `pass --all to re-record every row.`;
  }
  console.log(scopeNote);

  const { next, raised, added, lowered, removed } = planUpdate(files, allowlist, changed);

  const loosening = [...raised, ...added];
  if (loosening.length > 0 && !allowRaise) {
    fail(
      `refusing to loosen the ratchet.\n\n` +
        (raised.length > 0
          ? `Allowlisted file(s) now PAST their budget — recording the new count is a raise:\n\n${raised.join('\n')}\n\n`
          : '') +
        (added.length > 0
          ? `File(s) over ${LIMIT} lines with no row — recording them is a new exemption:\n\n${added.join('\n')}\n\n`
          : '') +
        `Shrink or split them (AGENTS.md house rule). If the growth is genuinely\n` +
        `justified, say why in the PR and re-run with --allow-raise; the row itself\n` +
        `is the reviewable line.\n\n` +
        `Nothing was written.`,
    );
  }

  if (next.size === 0) {
    fail(
      `refusing to write an allowlist with 0 rows: ${files.length} files measured and none ` +
        `over ${LIMIT} lines. That is either a genuinely clean tree — in which case delete ` +
        `the allowlist deliberately — or a --root that scanned the wrong place.`,
    );
  }

  writeFileSync(allowlistPath, renderAllowlist(allowlistText, next));

  for (const row of lowered) console.log(`lowered:${row}`);
  for (const row of removed) console.log(`removed:${row}`);
  for (const row of raised) console.log(`RAISED:${row}`);
  for (const row of added) console.log(`ADDED:${row}`);
  console.log(
    `check-module-size: wrote ${next.size} rows to ${allowlistPath} ` +
      `(${lowered.length} lowered, ${removed.length} removed, ${raised.length} raised, ${added.length} added).`,
  );

  // Re-evaluate against what was actually WRITTEN; the gate exits on the answer.
  // A scoped regenerate leaves inherited growth untouched by design, so it used
  // to print "Commit both." and exit 0 while the gate stayed red -- reporting
  // success for a run that fixed nothing the contributor was failing on.
  // check-module-size.mjs's docstring admitted this in prose and the code did
  // not act on it, which is the same shape as the header claim this whole
  // issue is about.
  //
  // `files` is still the right measurement to check against: the one write above
  // is the allowlist, whose `.txt` path `SOURCE_RE` never matches, so nothing in
  // the measured population moved and a second walk would re-derive the same
  // answer. That was NOT true while check-module-size.mjs carried the digest
  // pin, which is how the check could confirm a baseline the same run had
  // broken (#3727).
  const after = evaluate(files, next);
  if (after.newOffenders.length > 0 || after.grew.length > 0) {
    console.error(`
check-module-size: the allowlist was rewritten, but the gate is STILL RED for
files outside this change's scope:\n
${[...after.newOffenders, ...after.grew].join('\n')}

That growth came from main, not from your change, so a scoped regenerate cannot
reach it. Clear it with a maintainer sweep in its OWN commit and its own PR:

  pnpm lint:module-size-baseline --all --allow-raise
`);
    return true;
  }
  return false;
}
