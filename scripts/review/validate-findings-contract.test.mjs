/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two inventories that compare a published list with text, because the text is
 * the subject and nothing at run time reports it: the raise sites behind
 * REASONS, and the classes rubric.md asks the model for. Each one is marked with
 * its reason for the source-text gate. What the validator DOES is tested in
 * validate-findings.test.mjs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REASONS } from './validate-findings.mjs';
import { DEFECT_CLASSES, CLASS_VERDICTS } from './lib/defect-classes.mjs';

test('REASONS covers EVERY raise site in this file, and names nothing that is not one', () => {
  // `REASONS` is published for rubric-eval, which decides per reason whether a
  // refusal means the reviewer answered badly or the harness broke. A reason
  // added below and not added to the set would be classified as neither and stop
  // the eval blaming the harness -- so the guard lives here, next to the raise
  // sites, where the same commit that adds a reason has to walk past it.
  //
  // The first argument is read with a paren-balanced scan, not a regex: the
  // earlier version of this lived in rubric-eval and used `[^,)]+`, which
  // silently returns nothing when that argument contains a call.
  //
  // EVERY screaming-snake token in the argument must be known, and the site must
  // name at least one. Requiring only one hit let a ternary carry a second,
  // unclassified reason with every test green. Lowercase tokens are skipped,
  // which is what lets a condition like `kind === 'raw' ? ...` through without
  // a special case.
  //
  // SCANS FOUR FILES, NOT ONE, as of #3795: `checkSchema`/`checkProofOfWork`/
  // `validate`/`readText`/`stripFence`/`parseRaw`/`readInput` -- the raise
  // sites this guard exists to inventory -- moved to ./lib/finding-schema.mjs,
  // ./lib/finding-proof-of-work.mjs and ./lib/review-input-reader.mjs for the
  // module-size budget. Concatenated so "every raise site" still means every
  // raise site of THIS MODULE, not just of this one physical file.
  const src = [
    './validate-findings.mjs',
    './lib/finding-schema.mjs',
    './lib/finding-proof-of-work.mjs',
    './lib/review-input-reader.mjs',
    './lib/defect-classes.mjs',
  ]
    .map((p) => readFileSync(new URL(p, import.meta.url), 'utf8'))
    .join('\n');
  const NEEDLE = 'ValidateFindingsError(';
  const seen = new Set();
  const barren = [];
  const computed = [];
  let sites = 0;
  // An INVENTORY check, not a behaviour check: it asks whether a published
  // constant lists every reason this file can raise. There is no behavioural
  // form of that question -- driving all fifteen would mean constructing fifteen
  // failure inputs, several unreachable on purpose (OUT_UNWRITABLE). What it
  // guards is a data structure, not a call.
  // The ratchet scans this file as of #3639, so this marker is enforced, not
  // decorative: strip its reason text and CI fails on "markers that excuse
  // nothing".
  // @source-text-assertion-ok inventory of raise sites against the REASONS export
  for (let i = src.indexOf(NEEDLE); i !== -1; i = src.indexOf(NEEDLE, i + 1)) {
    sites += 1;
    let depth = 1;
    let j = i + NEEDLE.length;
    const start = j;
    for (; j < src.length && depth > 0; j += 1) {
      if (src[j] === '(') depth += 1;
      else if (src[j] === ')') depth -= 1;
      else if (src[j] === ',' && depth === 1) break;
    }
    // EVERY screaming-snake token in the argument must be a known reason, not
    // just one of them. Accepting a site because it named one left a second,
    // unclassified reason live in the code with all 59 tests green -- verified
    // by mutating the ternary's else branch to a new name. A lowercase token is
    // not reason-shaped, which is what lets the `kind === 'raw' ? ...` condition
    // through without a special case.
    const arg = src.slice(start, j);
    const tokens = [...arg.matchAll(/['"]([A-Z][A-Z0-9_]{2,})['"]/g)].map((m) => m[1]);
    const unknown = tokens.filter((r) => !REASONS.has(r));
    if (unknown.length) barren.push(`${arg.trim().slice(0, 50)} -> ${unknown.join(', ')}`);
    // A site whose first argument is a variable rather than a literal cannot be
    // read this way. That is NOT a failure -- hoisting a reason to a const is
    // behaviour-preserving and reddening it would train people to weaken this --
    // but it is counted, so the blind spot stays visible instead of growing.
    if (tokens.length === 0) computed.push(arg.trim().slice(0, 50));
    for (const r of tokens) seen.add(r);
  }
  assert.ok(sites > 0, 'the scan found no raise sites at all, which means it is broken');
  assert.deepEqual(barren, [], 'these raise sites name a reason that is not in REASONS');
  assert.equal(
    computed.length,
    0,
    `these raise sites build their reason from a variable, so this check cannot read them; ` +
      `add any new reason to REASONS by hand and raise this count: ${JSON.stringify(computed)}`,
  );

  // The alphabet is a THIRD copy of the same convention: `validatorReason` in
  // rubric-eval parses `[A-Z0-9_]+` off the printed line. A reason outside that
  // shape would be in REASONS, be classified, be raised, and still parse as null
  // at run time -- green everywhere, and the eval aborts calling it unknown.
  for (const r of REASONS) {
    // `r` comes from the imported REASONS constant, not from the file read
    // above; this pins a naming convention on that constant.
    // Enforced by the ratchet as of #3639, not decorative.
    // @source-text-assertion-ok naming convention on an imported constant
    assert.match(r, /^[A-Z][A-Z0-9_]*$/, `${r} is outside the alphabet validatorReason parses`);
  }

  const phantom = [...REASONS].filter((r) => !seen.has(r));
  assert.deepEqual(phantom, [], 'these are in REASONS but are never raised');
});

test('#3831: the rubric names EVERY class the validator enforces, and no others', () => {
  // TWO COPIES HELD TOGETHER BY NOTHING BUT PROSE is this repository's own named
  // failure. `rubric.md` is what the model is asked for; `DEFECT_CLASSES` is what
  // the validator refuses it over. A class present in one and absent from the
  // other is a permanent CLASS_PASS_INCOMPLETE on every clean review, or a class
  // nothing ever asks about.
  const rubric = readFileSync(new URL('./rubric.md', import.meta.url), 'utf8');
  for (const c of DEFECT_CLASSES) {
    // @source-text-assertion-ok rubric.md is the model's PROMPT, not this test's subject's source; its text is the artefact
    assert.ok(rubric.includes(`\`${c}\``), `rubric.md never names the class \`${c}\` the validator requires`);
  }
  for (const v of CLASS_VERDICTS) {
    // @source-text-assertion-ok as above: the prompt must offer the vocabulary the validator accepts
    assert.ok(rubric.includes(`\`${v}\``), `rubric.md never offers the verdict \`${v}\``);
  }

  // AND THE REVERSE. The loop above only catches a class the rubric FORGOT; a
  // class the rubric INVENTS is the other half, and it is the worse one: the
  // model would dutifully emit a row for it, `checkClassPass` would refuse the
  // row as not one of the rubric's classes, and every clean review on the lane
  // would fail with a message blaming the model for following the prompt.
  // Scoped to the required list, which is the enumeration the model is told to
  // reproduce, so ordinary backticked prose elsewhere in the file is not a
  // claim about the contract.
  const required = rubric.split('`class_pass` is required when `verdict` is `clean`')[1] ?? '';
  const listed = [...required.split('\n\n')[1].matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  assert.ok(listed.length > 0, 'the required-class enumeration must be findable in rubric.md');
  assert.deepEqual([...listed].sort(), [...DEFECT_CLASSES].sort(), 'the rubric asks for a different set than the validator enforces');
});
