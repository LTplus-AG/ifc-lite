/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The revert oracle's selection phase: from `<base>...<head>` to the production
 * files it will revert, the witnesses that may observe the revert, and the
 * runner plans that execute them. Every early verdict (dirty tree, empty diff,
 * nothing to observe, not applicable) is decided here, before the tree is
 * touched, through the session's `die` and `notApplicable`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { partialCargoManifestSelection } from './revert-oracle-cargo-lock.mjs';
import { productionRevertPaths, unsupportedProductionRenames } from './revert-oracle-paths.mjs';
import { parseNameStatus, classifyDiff, UNOBSERVED } from './revert-oracle.mjs';
import { partitionBrowserSpecs } from './revert-oracle-inert.mjs';
import { planBrowserSpecs } from './revert-oracle-browser-run.mjs';
import { isDependabotDependencyOnly } from './revert-oracle-dependabot.mjs';
import { unobservableDiffReason } from './revert-oracle-unobservable.mjs';
import { PULL_REQUEST_CHANNEL, EXIT_NOTHING_CHECKED, EXIT_INCONCLUSIVE, EXIT_UNOBSERVED } from './revert-oracle-result.mjs';
import { planRuns } from './revert-oracle-plan-runs.mjs';
import { loadTypeScript, typeOnlyProduction, typecheckPlans, gitShow } from './revert-oracle-type-only.mjs';
import { partitionRunnablePlans } from './revert-oracle-ledger.mjs';

export function selectRevert({ root, opts, session }) {
  const { die, notApplicable, gitOrDie } = session;

  // The tool mutates the working tree. It refuses to start on a dirty one, both
  // because a revert on top of local edits is meaningless and because a clean
  // tree is the invariant that makes restoration verifiable.
  const preStatus = gitOrDie(['status', '--porcelain']).trim();
  if (preStatus !== '') {
    die(EXIT_NOTHING_CHECKED, 'the working tree is dirty; this check needs a clean tree to revert into and to verify restoration against.', preStatus.split('\n'));
  }

  const baseSha = gitOrDie(['rev-parse', '--verify', `${opts.base}^{commit}`]).trim();
  const headSha = gitOrDie(['rev-parse', '--verify', `${opts.head}^{commit}`]).trim();
  session.setContext({ base: baseSha, head: headSha });
  const checkedOut = gitOrDie(['rev-parse', 'HEAD']).trim();
  if (headSha !== checkedOut) {
    die(EXIT_NOTHING_CHECKED, `--head ${opts.head} (${headSha.slice(0, 9)}) is not the checked-out commit (${checkedOut.slice(0, 9)}). Check it out first; this tool patches the working tree in place.`);
  }
  if (baseSha === headSha) die(EXIT_NOTHING_CHECKED, 'base and head are the same commit; there is no change to revert.');

  const mergeBase = gitOrDie(['merge-base', baseSha, headSha]).trim();
  const entries = parseNameStatus(gitOrDie(['diff', '--name-status', `${mergeBase}`, headSha]));
  if (entries.length === 0) die(EXIT_NOTHING_CHECKED, 'the diff is empty; nothing to check.');
  const unsupportedRenames = unsupportedProductionRenames(entries, opts.only);
  if (unsupportedRenames.length) die(EXIT_INCONCLUSIVE, 'unsupported cross-category production rename; non-production sources must stay pinned.', unsupportedRenames, { verdict: 'INCONCLUSIVE' });

  if (opts.ci && isDependabotDependencyOnly(process.env.PR_AUTHOR_LOGIN, entries)) {
    notApplicable(
      'Dependabot changed dependency manifests/lockfiles only; ' +
        'the normal build and test lanes provide the compatibility verdict.',
    );
  }
  const { production, test: testEntries, ignored, inert, warnings, cargoLockChanged } = classifyDiff(entries, (path) => ({ before: gitShow(root, mergeBase, path), after: gitShow(root, headSha, path) }));
  session.setContext({
    production: production.map((entry) => entry.path),
    tests: testEntries.map((entry) => entry.path),
  });
  for (const w of warnings) console.log(`  WARNING: ${w}`);

  // Version-only release bumps and comment-only edits: see revert-oracle-unobservable.mjs.
  if (opts.ci) {
    const reason = unobservableDiffReason(
      production,
      (path) => gitOrDie(['diff', '-U0', mergeBase, headSha, '--', path]),
      (path) => ({ beforeText: gitOrDie(['show', `${mergeBase}:${path}`]), afterText: gitOrDie(['show', `${headSha}:${path}`]) }),
    );
    if (reason) notApplicable(reason);
  }

  const prodPaths = productionRevertPaths(production, opts.only);
  if (opts.only.length > 0) {
    const before = productionRevertPaths(production).length;
    console.log(`  --only narrowed the revert set from ${before} to ${prodPaths.length} production file(s)`);
    if (prodPaths.length === 0) die(EXIT_NOTHING_CHECKED, `--only matched none of the ${before} changed production files.`);
  }

  const partialCargoSelection = partialCargoManifestSelection(
    cargoLockChanged, production.map((entry) => entry.path), prodPaths,
  );
  if (partialCargoSelection) {
    die(
      EXIT_NOTHING_CHECKED,
      '--only selected some changed Cargo.toml files, but Cargo.lock can be reverted only with every changed Cargo.toml.',
      partialCargoSelection,
    );
  }

  // #6267: Playwright specs run in a browser, and only when no cheaper test observes the revert.
  let { runnable: testPaths, browser: browserSpecs } = partitionBrowserSpecs(testEntries.map((e) => e.path).filter((p) => existsSync(join(root, p))), (p) => readFileSync(join(root, p), 'utf8'));
  if (opts.tests.length > 0) {
    if (opts.tests.some((p) => !existsSync(join(root, p)))) die(EXIT_NOTHING_CHECKED, '--test names a missing witness file.');
    ({ runnable: testPaths, browser: browserSpecs } = partitionBrowserSpecs(opts.tests, (p) => readFileSync(join(root, p), 'utf8')));
  }
  session.setContext({ production: prodPaths, tests: [...testPaths, ...browserSpecs] });

  console.log(
    `  files: ${production.length} production, ${testEntries.length} test, ${ignored.length} ignored, ${inert.length} inert`,
  );

  if (prodPaths.length === 0) {
    const message = 'this branch changes no production files; there is nothing whose absence a test could notice.';
    if (opts.ci) notApplicable(message);
    die(EXIT_NOTHING_CHECKED, message);
  }
  if (testPaths.length + browserSpecs.length === 0) {
    die(
      opts.ci ? EXIT_UNOBSERVED : EXIT_NOTHING_CHECKED,
      'this branch changes production code and adds/changes NO test file. That is itself the finding: nothing can observe the change.',
      production.map((e) => `changed: ${e.path}`),
      opts.ci ? { channel: PULL_REQUEST_CHANNEL, verdict: UNOBSERVED } : {},
    );
  }

  // #4472: when every production file erases to the same JavaScript, no test
  // RUN can observe the change -- only the type-checker can. Decided on the
  // revert set (after --only), at base vs head, with the repo's own typescript.
  const typeOnly = typeOnlyProduction(loadTypeScript(root), prodPaths, (side, p) => gitShow(root, side === 'base' ? mergeBase : headSha, p));
  const observer = typeOnly.typeOnly ? 'typecheck' : 'tests';
  console.log(`  observer: ${observer} (${typeOnly.reason})`);
  let plans;
  let unassigned;
  let support = [];
  if (observer === 'typecheck') {
    const t = typecheckPlans(testPaths, root);
    for (const s of t.skipped) console.log(`  skipped: ${s} is not TypeScript, so it cannot observe a type-only change`);
    if (t.plans.length === 0 && t.unassigned.length === 0) {
      die(
        opts.ci ? EXIT_UNOBSERVED : EXIT_NOTHING_CHECKED,
        'type-only production change, and none of the changed test files is TypeScript: nothing can observe it.',
        prodPaths.map((p) => `changed: ${p}`),
        opts.ci ? { channel: PULL_REQUEST_CHANNEL, verdict: UNOBSERVED } : {},
      );
    }
    ({ plans, unassigned } = t);
    support = t.skipped;
    for (const s of browserSpecs) console.log(`  set aside: ${s} is a Playwright spec; a browser cannot observe a type-only change`);
  } else {
    ({ plans, unassigned, support } = planRuns(testPaths, root));
    const browser = planBrowserSpecs(browserSpecs, root, { prodPaths });
    plans.push(...browser.plans);
    unassigned.push(...browser.gaps);
  }
  const partitioned = partitionRunnablePlans(plans, unassigned);
  plans = partitioned.runnable;
  const { gaps } = partitioned;
  for (const gap of gaps) console.log(`  capability gap: ${gap.file}: ${gap.reason}`);
  for (const file of support) console.log(`  support: ${file} (not an independently executable test entrypoint)`);
  for (const p of plans) {
    console.log(`  runner: ${relative(root, p.dir) || '.'} -> ${p.runner.bin} ${p.runner.args.join(' ')}`);
  }

  return { headSha, mergeBase, entries, cargoLockChanged, prodPaths, testPaths, browserSpecs, observer, plans, gaps, support };
}
