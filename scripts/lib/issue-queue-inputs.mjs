// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The issue-queue gate's inputs, the config reader and the one GraphQL read of
 * the pull request, plus the two primitives they share with the verdict: the
 * refusal type and login folding. The verdict is in ./issue-queue-verdict.mjs.
 * scripts/enforce-pipeline-labels.mjs reads the same config through readConfig.
 * Imports node builtins and sibling libs only, because issue-queue.yml runs
 * the gate's tests without `pnpm install`.
 */

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { existsOrThrow } from './exists-or-throw.mjs';

/** A named, actionable refusal. Every exit path of check-issue-queue.mjs carries one. */
export class IssueQueueError extends Error {
  /** @param {string} reason @param {string} message */
  constructor(reason, message) {
    super(message);
    this.reason = reason;
    this.name = 'IssueQueueError';
  }
}

// ---------------------------------------------------------------- identity

/**
 * One actor, three spellings, one key.
 *
 * Measured on PR #3333: `gh pr list --json author` says `app/dependabot`,
 * GraphQL's `author { login }` on the same PR says `dependabot`, and REST says
 * `dependabot[bot]`. A config listing one spelling would be silently inert
 * against the other two -- and "silently inert" is how an exemption nobody
 * notices becomes an exemption nobody has.
 *
 * @param {unknown} login
 * @returns {string | null} the folded key, or null if there was no login.
 */
export function normaliseLogin(login) {
  if (typeof login !== 'string') return null;
  const trimmed = login.trim().toLowerCase();
  if (trimmed === '') return null;
  return trimmed.replace(/^app\//, '').replace(/\[bot\]$/, '');
}

// ------------------------------------------------------------------ config

/** @param {string} path */
export function readConfig(path) {
  // existsOrThrow: an unreadable config (EACCES, ENOTDIR) must not report as a
  // MISSING one, because the two have different remedies and only one of them
  // is 'create the file'.
  if (!existsOrThrow(path, 'the issue-queue config', (m) => { throw new IssueQueueError('BAD_CONFIG', m); })) {
    throw new IssueQueueError(
      'NO_CONFIG',
      `Config \`${path}\` is missing. A missing label name is NOT an empty one: with no ` +
        '`readyLabel` this gate would compare every issue against `undefined`, match nothing, ' +
        'and fail every PR in the repository for a reason that is about the config rather than ' +
        'about the work.',
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new IssueQueueError('BAD_CONFIG', `Config \`${path}\` is not valid JSON: ${err.message}`);
  }

  for (const key of ['readyLabel', 'escapeLabel']) {
    if (typeof cfg[key] !== 'string' || cfg[key].trim() === '') {
      throw new IssueQueueError(
        'BAD_CONFIG',
        `\`${key}\` in \`${path}\` must be a non-empty string; found ` +
          `${JSON.stringify(cfg[key])}.`,
      );
    }
  }
  // COMPARED CASE-INSENSITIVELY, because label MATCHING is. Once both lookups
  // fold case, `ready` and `Ready` are the same label to this gate, so a
  // case-sensitive equality check here would wave through exactly the collapse
  // the message below warns about.
  if (String(cfg.readyLabel).toLowerCase() === String(cfg.escapeLabel).toLowerCase()) {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`readyLabel\` and \`escapeLabel\` in \`${path}\` are both ` +
        `${JSON.stringify(cfg.readyLabel)} and ${JSON.stringify(cfg.escapeLabel)}, which this ` +
        'gate matches case-insensitively and therefore treats as one label. They are applied ' +
        'to different objects -- one to an ' +
        'ISSUE to queue it, one to a PULL REQUEST to bypass the queue -- and collapsing them ' +
        'into one word means a contributor who can label their own PR has also granted ' +
        'themselves the queue.',
    );
  }
  // NOT defaulted, on purpose. `undefined` is falsy, so a typo in this key
  // would silently downgrade the gate to advisory -- which is the exact
  // difference between hole (2) being closed and being open.
  // `mode` is NOT defaulted in code, for the reason every other knob in this
  // config is not: a missing value must be a refusal, never a silent choice of
  // the weaker behaviour. Defaulting to 'advisory' would mean a corrupted config
  // downgrades the gate to a no-op and prints ticks while doing it.
  if (cfg.mode !== 'advisory' && cfg.mode !== 'enforcing') {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`mode\` in \`${path}\` must be "advisory" or "enforcing"; found ` +
        `${JSON.stringify(cfg.mode)}. Advisory prints the same verdict and exits 0; ` +
        'enforcing exits 1. There is no default: a missing mode is a broken config, ' +
        'not a request for the lenient one.',
    );
  }
  if (typeof cfg.requireLabelAuthority !== 'boolean') {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`requireLabelAuthority\` in \`${path}\` must be true or false; found ` +
        `${JSON.stringify(cfg.requireLabelAuthority)}. It is not defaulted on purpose: a missing ` +
        'key reads as falsy, and a falsy value here turns the self-applied-label rule off ' +
        'without anyone deciding to.',
    );
  }
  if (!Array.isArray(cfg.labelAuthorities)) {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`labelAuthorities\` in \`${path}\` must be an array of logins.`,
    );
  }
  if (cfg.requireLabelAuthority && cfg.labelAuthorities.length === 0) {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`requireLabelAuthority\` is true but \`labelAuthorities\` in \`${path}\` is empty. Every ` +
        'label would then be self-applied by definition and no PR could ever pass on a label. ' +
        'That is not a strict gate, it is a broken one.',
    );
  }
  if (!Array.isArray(cfg.exemptLogins)) {
    throw new IssueQueueError(
      'BAD_CONFIG',
      `\`exemptLogins\` in \`${path}\` must be an array of logins (it may be empty).`,
    );
  }
  for (const [key, list] of [
    ['labelAuthorities', cfg.labelAuthorities],
    ['exemptLogins', cfg.exemptLogins],
  ]) {
    for (const entry of list) {
      if (normaliseLogin(entry) === null) {
        throw new IssueQueueError(
          'BAD_CONFIG',
          `\`${key}\` in \`${path}\` contains ${JSON.stringify(entry)}, which is not a login.`,
        );
      }
    }
  }

  return {
    readyLabel: cfg.readyLabel,
    escapeLabel: cfg.escapeLabel,
    // Carried through DELIBERATELY. This return is an explicit allowlist, not a
    // spread, so a key validated above but omitted here reads as `undefined` at
    // the call site while the validation still passes -- the gate then behaves as
    // though the knob were unset and nothing says so. `mode` was added and lost
    // exactly that way once; the advisory branch never fired and the only symptom
    // was a correct-looking exit 1.
    mode: cfg.mode,
    requireLabelAuthority: cfg.requireLabelAuthority,
    labelAuthorities: new Set(cfg.labelAuthorities.map(normaliseLogin)),
    exemptLogins: new Set(cfg.exemptLogins.map(normaliseLogin)),
  };
}

// ---------------------------------------------------------------- GraphQL

/**
 * ONE round trip, and every field it selects is load-bearing.
 *
 * `closingIssuesReferences` is the whole of part 1 -- see the header of
 * check-issue-queue.mjs for why the PR body is not evidence.
 * `timelineItems(itemTypes:[LABELED_EVENT])` with `actor` is the whole of
 * part 2. Every connection also selects `pageInfo`, because a truncated read
 * that reports success is the failure mode this repo keeps paying for: a page
 * boundary must look DIFFERENT from an empty answer, and here it does -- it is
 * a named non-zero exit.
 *
 * `last: 100` on the timelines, not `first`: the NEWEST LabeledEvent for a
 * label is the one that put it there, and with `last` the newest is on the page
 * we read. `first` would return the OLDEST hundred, so on any relabelled issue
 * the gate would attribute the current label to whoever applied a long-removed
 * one.
 */
const PR_QUERY = `
query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      number
      title
      body
      author { login }
      labels(first:100) { pageInfo { hasNextPage } nodes { name } }
      timelineItems(last:100, itemTypes:[LABELED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes { ... on LabeledEvent { label { name } actor { login } createdAt } }
      }
      closingIssuesReferences(first:50) {
        pageInfo { hasNextPage }
        nodes {
          number title state
          labels(first:100) { pageInfo { hasNextPage } nodes { name } }
          timelineItems(last:100, itemTypes:[LABELED_EVENT]) {
            pageInfo { hasPreviousPage }
            nodes { ... on LabeledEvent { label { name } actor { login } createdAt } }
          }
        }
      }
    }
  }
}`;

/**
 * `gh api graphql`, fail-closed. Anything but a clean exit and parseable JSON
 * with no `errors` array is an error with its own reason, never an empty
 * result: an unread PR is not an unqueued PR and it is not a queued one either.
 *
 * @param {{ repo: string, pr: string }} opts
 */
export function fetchPayload(opts) {
  const slash = opts.repo.indexOf('/');
  if (slash <= 0 || slash === opts.repo.length - 1) {
    throw new IssueQueueError(
      'NO_REPO',
      `\`${opts.repo}\` is not \`owner/name\`. Guessing would mean adjudicating a repository ` +
        'this gate never confirmed.',
    );
  }
  const number = Number(opts.pr);
  if (!Number.isInteger(number) || number <= 0) {
    throw new IssueQueueError(
      'BAD_ARGS',
      `\`--pr\` needs a positive integer; got ${JSON.stringify(opts.pr)}. The GraphQL variable is ` +
        'typed `Int!`, so a non-numeric value is a server-side error rather than a local one, ' +
        'and the failure would read as a GitHub outage.',
    );
  }
  const args = [
    'api',
    'graphql',
    '-f',
    `query=${PR_QUERY}`,
    '-f',
    `owner=${opts.repo.slice(0, slash)}`,
    '-f',
    `name=${opts.repo.slice(slash + 1)}`,
    '-F',
    `number=${number}`,
  ];
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (r.error) {
    throw new IssueQueueError(
      'GH_UNAVAILABLE',
      `Could not spawn \`gh\` to read PR #${opts.pr}: ${r.error.message}. Without it this gate ` +
        'cannot see the issue links, and unseen links are not absent ones.',
    );
  }
  let parsed = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    parsed = null;
  }
  // ORDER MATTERS: `gh` exits non-zero on a GraphQL error but still prints the
  // `errors` array, and that array says WHICH field failed. Reporting the exit
  // code alone would turn "you lack `pull-requests: read`" into "gh exited 1".
  const errors = parsed && Array.isArray(parsed.errors) ? parsed.errors : null;
  if (errors && errors.length > 0) {
    throw new IssueQueueError(
      'GRAPHQL_ERRORS',
      `GitHub's GraphQL API returned ${errors.length} error(s) for PR #${opts.pr}: ` +
        errors.map((e) => e?.message ?? JSON.stringify(e)).join('; '),
    );
  }
  if (r.status !== 0) {
    throw new IssueQueueError(
      'GH_ERROR',
      `\`gh api graphql\` exited ${r.status} reading PR #${opts.pr}: ` +
        `${(r.stderr || '').trim() || '(no stderr)'}. A permissions failure and a PR that closes ` +
        'nothing are indistinguishable from the exit code alone, so this fails.',
    );
  }
  if (parsed === null) {
    throw new IssueQueueError(
      'GH_BAD_JSON',
      `\`gh api graphql\` returned unparseable output reading PR #${opts.pr}.`,
    );
  }
  return parsed;
}
