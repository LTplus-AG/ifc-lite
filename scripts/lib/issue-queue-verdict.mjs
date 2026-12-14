// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The issue-queue gate's verdict: normalising the GraphQL payload into a pull
 * request record, then judging it against the config. Pure; the reads live in
 * ./issue-queue-inputs.mjs and the CLI in scripts/check-issue-queue.mjs.
 * Imports sibling libs only, because issue-queue.yml runs the gate's tests
 * without `pnpm install`.
 */

import { buildRefIssues, findNearMissRefIssueNumbers, partialWorkVerdict, unqueuedRefsNote, nearMissRefsNote } from './issue-refs.mjs';
import { IssueQueueError, normaliseLogin } from './issue-queue-inputs.mjs';

// ------------------------------------------------------------ normalising

/**
 * The newest actor to have applied `label`, out of a LabeledEvent timeline.
 *
 * Three outcomes, and they are three because two would lose the one that
 * matters: `{ applier }` when an event explains the label, `{ applier: null,
 * truncated: false }` when no event does (a deleted actor, or a label applied
 * before the timeline this read covers), and `{ applier: null, truncated: true
 * }` when the page boundary means the answer is simply not known. Only the
 * first may lead to a pass.
 *
 * @param {{ nodes: unknown[], truncated: boolean }} timeline
 * @param {string} label
 */
function labelApplier(timeline, label) {
  // Newest-last, because the query asks for `last:100`. Walking backwards
  // finds the event that put the CURRENT label there, not a removed ancestor.
  for (let i = timeline.nodes.length - 1; i >= 0; i -= 1) {
    const node = timeline.nodes[i];
    // Case-folded, for the same reason the presence check below is: a label
    // created as `Ready` must resolve to the same event as one created as
    // `ready`, or the label is FOUND and its applier is not, which reports
    // UNKNOWN_LABEL_APPLIER on a label a maintainer plainly applied.
    if (String(node?.label?.name ?? '').toLowerCase() !== String(label).toLowerCase()) continue;
    const applier = normaliseLogin(node?.actor?.login);
    // An event with no readable actor is not evidence of authority, so the
    // walk STOPS here rather than falling through to an older event by a
    // different actor. The older event did not apply this label.
    return { applier, truncated: false, at: node?.createdAt ?? null };
  }
  return { applier: null, truncated: timeline.truncated, at: null };
}

/** @param {unknown} conn @param {string} what */
function labelSet(conn, what) {
  const nodes = Array.isArray(conn?.nodes) ? conn.nodes : null;
  if (nodes === null) {
    throw new IssueQueueError(
      'NO_LABELS',
      `${what} returned no label list at all. Refusing to read a missing list as an empty one.`,
    );
  }
  if (conn?.pageInfo?.hasNextPage === true) {
    throw new IssueQueueError(
      'LABELS_TRUNCATED',
      `${what} carries more than 100 labels, so this gate did not read all of them and cannot ` +
        'say whether the deciding label is among them. This is a gate bug (the fix is ' +
        'pagination), not something a contributor can act on -- but a partial read that ' +
        'reported success would be worse.',
    );
  }
  return nodes.map((n) => n?.name).filter((n) => typeof n === 'string');
}

/** @param {unknown} conn @param {string} what */
function timelineOf(conn, what) {
  const nodes = Array.isArray(conn?.nodes) ? conn.nodes : null;
  if (nodes === null) {
    throw new IssueQueueError(
      'NO_TIMELINE',
      `${what} returned no label history. Refusing to read a missing history as "nobody applied ` +
        'anything".',
    );
  }
  return { nodes, truncated: conn?.pageInfo?.hasPreviousPage === true };
}

/**
 * A raw GraphQL payload into the shape `evaluate` adjudicates.
 *
 * Pure, so the harness can drive it over payloads captured from the live API via
 * `--dump` and replayed with `--state-file` -- the parser and the policy are both
 * under test, rather than the policy over a hand-rolled shape the parser never
 * sees. The harness drives this as a SUBPROCESS (real argv, real config reads,
 * real exit codes), not by importing it; the `export` keeps it addressable for a
 * future in-process caller and is not evidence that one exists today.
 *
 * @param {unknown} payload
 */
export function normalisePullRequest(payload) {
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
    throw new IssueQueueError(
      'GRAPHQL_ERRORS',
      `Payload carries ${payload.errors.length} GraphQL error(s): ` +
        payload.errors.map((e) => e?.message ?? JSON.stringify(e)).join('; '),
    );
  }
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr || typeof pr !== 'object') {
    throw new IssueQueueError(
      'NO_PULL_REQUEST',
      'The payload has no `data.repository.pullRequest`. GitHub returns `null` there for a PR ' +
        'this token cannot see as well as for one that does not exist, and neither is a PR that ' +
        'passed.',
    );
  }
  const author = normaliseLogin(pr.author?.login);
  if (author === null) {
    // GitHub nulls `author` for a deleted account. Everything below is scoped
    // by identity -- exemption, and who applied the label -- so an unknown
    // author is an unanswerable question, not an unexempt one.
    throw new IssueQueueError(
      'NO_AUTHOR',
      `PR #${pr.number ?? '(unknown)'} has no readable author login. Exemption and label ` +
        'authority are both identity questions, and neither can be answered over a null actor.',
    );
  }

  const issuesConn = pr.closingIssuesReferences;
  if (!Array.isArray(issuesConn?.nodes)) {
    throw new IssueQueueError(
      'NO_CLOSING_ISSUES',
      `PR #${pr.number} returned no \`closingIssuesReferences\` list at all. An absent list and ` +
        'an empty one are different answers: the first means the read failed, and this gate ' +
        'never converts a failed read into "closes nothing".',
    );
  }
  if (issuesConn.pageInfo?.hasNextPage === true) {
    throw new IssueQueueError(
      'ISSUES_TRUNCATED',
      `PR #${pr.number} closes more than 50 issues, so this gate did not read all of them. It ` +
        'will not report "none of them is ready" over a list it did not finish.',
    );
  }

  return {
    number: pr.number,
    title: typeof pr.title === 'string' ? pr.title : '',
    author,
    labels: labelSet(pr.labels, `PR #${pr.number}`),
    labelHistory: timelineOf(pr.timelineItems, `PR #${pr.number}`),
    issues: issuesConn.nodes.map((issue) => ({
      number: issue?.number,
      title: typeof issue?.title === 'string' ? issue.title : '',
      state: typeof issue?.state === 'string' ? issue.state : '(unknown)',
      labels: labelSet(issue?.labels, `Issue #${issue?.number}`),
      labelHistory: timelineOf(issue?.timelineItems, `Issue #${issue?.number}`),
    })),
    refIssues: buildRefIssues(pr.body, issuesConn.nodes, payload?.refIssues, labelSet, timelineOf), nearMissRefs: findNearMissRefIssueNumbers(pr.body), // #4147, cosmetic near-miss hint
  };
}

// ------------------------------------------------------------- the verdict

/**
 * Adjudicate one label as a steering signal.
 *
 * @returns {{ ok: boolean, reason: string | null, applier: string | null, at: string | null }}
 */
function adjudicateLabel(holder, label, cfg) {
  // Case-folded on BOTH sides, for the reason normaliseLogin exists. GitHub
  // labels are case-preserving and a maintainer creating `ready` through the web
  // UI can easily land `Ready`. Matched case-sensitively, every non-exempt PR
  // then fails reporting "#N has no `ready` label (it has: Ready)" -- a remedy
  // that has already been performed, which is the worst kind of failure message.
  const wanted = String(label).toLowerCase();
  if (!holder.labels.some((l) => String(l).toLowerCase() === wanted)) {
    return { ok: false, reason: 'ABSENT', applier: null, at: null };
  }
  if (!cfg.requireLabelAuthority) {
    return { ok: true, reason: 'UNCHECKED', applier: null, at: null };
  }
  const { applier, truncated, at } = labelApplier(holder.labelHistory, label);
  if (applier === null) {
    return {
      ok: false,
      reason: truncated ? 'LABEL_HISTORY_TRUNCATED' : 'UNKNOWN_LABEL_APPLIER',
      applier: null,
      at: null,
    };
  }
  if (!cfg.labelAuthorities.has(applier)) {
    return { ok: false, reason: 'SELF_APPLIED_LABEL', applier, at };
  }
  return { ok: true, reason: 'AUTHORISED', applier, at };
}

/**
 * The whole check over data already fetched. Split out so `--state-file` can
 * reach every branch -- including every fail-closed one -- without a network, a
 * token, or a real PR, and so that the SAME function runs in CI as runs there.
 * The harness reaches it through that flag, not through an import.
 *
 * @param {{ pr: ReturnType<typeof normalisePullRequest>, cfg: ReturnType<typeof import('./issue-queue-inputs.mjs').readConfig> }} args
 * @returns {{ ok: boolean, verdict: string, escapeProblem: string|null, lines: string[] }}
 */
export function evaluate({ pr, cfg }) {
  const lines = [];

  // ---- exempt authors, first, because the rest of the gate does not apply.
  if (cfg.exemptLogins.has(pr.author)) {
    lines.push(
      `ℹ️  EXEMPT_AUTHOR: \`${pr.author}\` is in \`exemptLogins\`, so this PR is not adjudicated.`,
      '   The maintainer sets direction by definition, and a bot has no work queue to steer.',
    );
    return { ok: true, verdict: 'EXEMPT_AUTHOR', escapeProblem: null, lines };
  }

  // ---- the escape hatch.
  const escape = adjudicateLabel(pr, cfg.escapeLabel, cfg);
  if (escape.ok) {
    lines.push(
      `✅ ESCAPE_LABEL: this PR carries \`${cfg.escapeLabel}\`` +
        (escape.applier ? `, applied by \`${escape.applier}\`` : '') +
        (escape.at ? ` at ${escape.at}` : '') +
        ', so the queue is bypassed deliberately.',
      '   This gate cannot tell an urgent drive-by fix from unwanted work — that judgement is ' +
        'the label, and it is a human one.',
    );
    return { ok: true, verdict: 'ESCAPE_LABEL', escapeProblem: null, lines };
  }
  // A BAD ESCAPE LABEL MUST NOT FAIL A PR THE QUEUE CHECK WOULD PASS.
  //
  // This block used to `return { ok: false }` here, before `pr.issues` was ever
  // read. A contributor who optimistically added `unqueued` to a PR that ALREADY
  // closed a `ready` issue got a red check, and the printed remedy ("a maintainer
  // applies it") was the wrong fix: the PR was properly queued and the correct
  // action was to remove the label. The escape hatch is a way to PASS something
  // the queue would refuse; it can never be the reason a queued PR fails.
  //
  // So a failed escape is remembered, not returned. If the queue check passes,
  // the PR passes and the bad label is reported as a note. If the queue check
  // also fails, both are reported, because then the escape is the route the
  // contributor was actually trying to take and its remedy is the useful one.
  const escapeProblem =
    escape.reason === 'SELF_APPLIED_LABEL'
      ? [
          `⚠️  SELF_APPLIED_LABEL: this PR carries \`${cfg.escapeLabel}\`, but it was applied by ` +
            `\`${escape.applier}\`, who is not in \`labelAuthorities\`.`,
          '   An escape label the author applies to their own PR is not an escape hatch, it is ' +
            'the absence of a gate.',
          '   REMEDY: a maintainer applies it. Re-applying it yourself reproduces this with your ' +
            'login in it.',
        ]
      : escape.reason === 'UNKNOWN_LABEL_APPLIER' || escape.reason === 'LABEL_HISTORY_TRUNCATED'
        ? [
            `⚠️  ${escape.reason}: this PR carries \`${cfg.escapeLabel}\`, but no readable ` +
              'LabeledEvent says who applied it' +
              (escape.reason === 'LABEL_HISTORY_TRUNCATED'
                ? ' within the newest 100 label events.'
                : '.'),
            '   A label with no author is not evidence of authority. REMEDY: remove it and have ' +
              'a maintainer re-apply it.',
          ]
        : null;

  if (pr.issues.length === 0) {
    // #4147: honest partial work -- a `ready`, OPEN issue named with a non-closing keyword. Can
    // only WIDEN this failure into a pass, never narrow a pass into a fail; see lib/issue-refs.mjs.
    const partial = partialWorkVerdict({ refIssues: pr.refIssues, readyLabel: cfg.readyLabel, adjudicateLabel: (h, l) => adjudicateLabel(h, l, cfg), escapeProblem, escapeReason: escape.reason });
    if (partial) return partial;
    lines.push(
      // Conditional on escapeProblem: the PR may well CARRY the escape label and
      // have it rejected below. Saying "carries no `unqueued` label" while the
      // same output prints "this PR carries `unqueued`, but ..." is a
      // self-contradicting message, and the header line already printed the label.
      escapeProblem
        ? `❌ NO_LINKED_ISSUE: this PR closes no issue, and its \`${cfg.escapeLabel}\` label ` +
          'does not authorise the bypass (see below).'
        : '❌ NO_LINKED_ISSUE: this PR closes no issue, and carries no ' +
          `\`${cfg.escapeLabel}\` label.`,
      '   Read from `closingIssuesReferences`, which is the field GitHub itself acts on at ' +
        'merge time — NOT from the PR body.',
      '   A body regex disagrees with the real link in both directions: #2978 had a DISCLAIMER ' +
        'sentence ("this PR does',
      '   not close #2934") that GitHub\'s keyword scanner read as a closing link, and a link ' +
        'can equally come from a',
      '   branch commit message or a maintainer\'s manual sidebar link, neither of which is in ' +
        'the body at all.',
      '   REMEDY: file the issue, ask for the `' +
        cfg.readyLabel +
        '` label, and add `Closes #N` to this PR. If it genuinely',
      `   cannot wait, ask a maintainer for \`${cfg.escapeLabel}\`.`,
      '   If you pushed the linking commit after opening this PR, re-run: the link appears when ' +
        'the commit does.',
    );
    lines.push(...unqueuedRefsNote(pr.refIssues, cfg.readyLabel), ...nearMissRefsNote(pr.nearMissRefs)); // #4147
    if (escapeProblem) lines.push('', ...escapeProblem);
    // The PRIMARY failure is the verdict; the escape problem is carried in
    // `lines`. Returning escape.reason here made the field disagree with the
    // banner, which nothing reads today and a future job-summary step would.
    // `escape.reason` is 'ABSENT' when the PR simply carries no escape label,
    // which is the COMMON case and not a problem. Reporting it here put a
    // truthy value on the field for every ordinary failure, re-creating the
    // banner/field contradiction that moving this off `verdict` removed.
    return { ok: false, verdict: 'NO_LINKED_ISSUE', escapeProblem: escapeProblem ? escape.reason : null, lines };
  }

  const verdicts = pr.issues.map((issue) => ({
    issue,
    ...adjudicateLabel(issue, cfg.readyLabel, cfg),
  }));
  const queued = verdicts.filter((v) => v.ok);
  if (queued.length > 0) {
    for (const v of queued) {
      lines.push(
        `✅ READY_ISSUE: closes #${v.issue.number} (${v.issue.state}), which carries ` +
          `\`${cfg.readyLabel}\`` +
          (v.applier ? `, applied by \`${v.applier}\`` : '') +
          (v.at ? ` at ${v.at}` : '') +
          '.',
      );
      lines.push(`      ${v.issue.title}`);
    }
    if (queued.length < verdicts.length) {
      lines.push(
        `   ${verdicts.length - queued.length} other linked issue(s) are not queued; one ready ` +
          'issue is enough.',
      );
    }
    if (escapeProblem) {
      lines.push('', ...escapeProblem, '   This PR passes on its `ready` issue regardless.');
    }
    return { ok: true, verdict: 'READY_ISSUE', escapeProblem: escapeProblem ? escape.reason : null, lines };
  }

  // Every linked issue failed. Name each one WITH ITS OWN reason: "none is
  // ready" and "one is ready but you labelled it yourself" have different
  // remedies, and collapsing them would send a contributor to the wrong one.
  lines.push(
    `❌ UNQUEUED_WORK: this PR closes ${verdicts.length} issue(s), and not one of them carries a ` +
      `\`${cfg.readyLabel}\` label from an authorised labeller.`,
  );
  for (const v of verdicts) {
    if (v.reason === 'SELF_APPLIED_LABEL') {
      lines.push(
        `      - #${v.issue.number} carries \`${cfg.readyLabel}\`, but \`${v.applier}\` applied ` +
          'it and is not in `labelAuthorities`.',
      );
    } else if (v.reason === 'LABEL_HISTORY_TRUNCATED' || v.reason === 'UNKNOWN_LABEL_APPLIER') {
      lines.push(
        `      - #${v.issue.number} carries \`${cfg.readyLabel}\`, but no readable event says ` +
          `who applied it (${v.reason}).`,
      );
    } else {
      lines.push(
        `      - #${v.issue.number} has no \`${cfg.readyLabel}\` label` +
          (v.issue.labels.length > 0 ? ` (it has: ${v.issue.labels.join(', ')})` : ' (no labels)') +
          '.',
      );
    }
  }
  lines.push(
    '   Filing an issue for your own sweep and then closing it does not make the sweep ' +
      'requested. The label is the request.',
    `   REMEDY: ask the maintainer to label one of these \`${cfg.readyLabel}\`, or to label this ` +
      `PR \`${cfg.escapeLabel}\` if it should not wait.`,
    '',
    '   NOTE: labelling an ISSUE does not re-run this check. It fires the `issues` event and ' +
      'this workflow listens to `pull_request`, so the row stays stale until this PR is pushed ' +
      'to, edited, relabelled, or re-run by hand.',
  );
  if (escapeProblem) lines.push('', ...escapeProblem);
  return { ok: false, verdict: 'UNQUEUED_WORK', escapeProblem: escapeProblem ? escape.reason : null, lines };
}
