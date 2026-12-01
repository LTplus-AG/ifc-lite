/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which verified webhook deliveries are worth an early tick. A tick reads
 * GitHub itself every 60 s (5 s while work is pending), so a delivery only
 * ever makes the next tick come sooner; one the planner would not react to
 * is dropped with a 202 and costs nothing beyond the Worker request.
 *
 * Runs on the payload alone, without the policy (the Worker has no GitHub
 * access): "queue label" means a name in `WEBHOOK_LABELS` (comma-separated,
 * mirror of `.github/queue-bot.yml` `labels`), or, without it, `queue`,
 * `queue:*` and `grok-bot:*`. A comment on the control issue matters only
 * when it carries a `/queue` line (commands.ts parses nothing else), so the
 * control issue number is not needed here.
 *
 * Kept, everything else dropped:
 * - `pull_request`: opened, reopened, closed, synchronize, ready_for_review,
 *   converted_to_draft, labeled, unlabeled, and edited when the base changed,
 *   on a queue-labelled PR (labeled/unlabeled also when the label itself is a
 *   queue label, which covers removing the last one).
 * - `pull_request_review`, `pull_request_review_thread`: on a queue-labelled PR.
 * - `issue_comment` created/edited: a `/queue` line, or on a queue-labelled PR.
 * - `push`: `main`, `queue/**`, `queue-build/**`.
 * - `label` (repository labels): a queue label created, edited or deleted.
 * - `check_suite` / `check_run` / `workflow_run` completed on a `queue/**`
 *   branch (optional subscriptions; everything else of theirs is CI noise).
 */

export interface WebhookVerdict {
  relevant: boolean;
  /** Short reason, for tests and debugging; never contains payload text. */
  why: string;
}

type Obj = Record<string, unknown>;

const PR_ACTIONS = new Set(['opened', 'reopened', 'closed', 'synchronize', 'ready_for_review', 'converted_to_draft', 'labeled', 'unlabeled', 'edited']);
const REVIEW_ACTIONS = new Set(['submitted', 'edited', 'dismissed', 'resolved', 'unresolved']);
const COMMENT_ACTIONS = new Set(['created', 'edited']);
const LABEL_ACTIONS = new Set(['created', 'edited', 'deleted']);
const QUEUE_BRANCH = /^(queue|queue-build)\//;
const PUSH_REF = /^refs\/heads\/(main$|queue\/|queue-build\/)/;
const QUEUE_LINE = /^\s*\/queue(\s|$)/m;

function obj(v: unknown): Obj | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Parses `WEBHOOK_LABELS`; null means "use the default rule". */
export function labelSet(raw: string | undefined): ReadonlySet<string> | null {
  const names = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return names.length > 0 ? new Set(names) : null;
}

export function isQueueLabel(name: string, labels: ReadonlySet<string> | null): boolean {
  if (labels) return labels.has(name);
  return name === 'queue' || name.startsWith('queue:') || name.startsWith('grok-bot:');
}

function labelled(subject: Obj | null, labels: ReadonlySet<string> | null): boolean {
  const list = subject?.labels;
  if (!Array.isArray(list)) return false;
  return list.some((l) => isQueueLabel(str(obj(l)?.name), labels));
}

const keep = (why: string): WebhookVerdict => ({ relevant: true, why });
const drop = (why: string): WebhookVerdict => ({ relevant: false, why });

/** Decides from the event name and the parsed payload (null when the body is not JSON). */
export function classifyDelivery(event: string, payload: Obj | null, labels: ReadonlySet<string> | null): WebhookVerdict {
  if (!payload) return drop('body is not JSON');
  const action = str(payload.action);
  switch (event) {
    case 'pull_request': {
      if (!PR_ACTIONS.has(action)) return drop(`pull_request ${action || '?'} is ignored`);
      if (action === 'edited' && !obj(obj(payload.changes)?.base)) return drop('pull_request edited without a base change');
      const pr = obj(payload.pull_request);
      if (labelled(pr, labels)) return keep(`pull_request ${action} on a queue-labelled PR`);
      if ((action === 'labeled' || action === 'unlabeled') && isQueueLabel(str(obj(payload.label)?.name), labels)) return keep(`queue label ${action}`);
      return drop(`pull_request ${action} on a PR without a queue label`);
    }
    case 'pull_request_review':
    case 'pull_request_review_thread':
      if (!REVIEW_ACTIONS.has(action)) return drop(`${event} ${action || '?'} is ignored`);
      return labelled(obj(payload.pull_request), labels) ? keep(`${event} ${action} on a queue-labelled PR`) : drop(`${event} on a PR without a queue label`);
    case 'issue_comment': {
      if (!COMMENT_ACTIONS.has(action)) return drop(`issue_comment ${action || '?'} is ignored`);
      if (QUEUE_LINE.test(str(obj(payload.comment)?.body))) return keep('a /queue command');
      const issue = obj(payload.issue);
      if (obj(issue?.pull_request) && labelled(issue, labels)) return keep('comment on a queue-labelled PR');
      return drop('comment without a /queue line');
    }
    case 'push':
      return PUSH_REF.test(str(payload.ref)) ? keep('push to main or a queue ref') : drop('push to another ref');
    case 'label':
      return LABEL_ACTIONS.has(action) && isQueueLabel(str(obj(payload.label)?.name), labels) ? keep(`queue label ${action}`) : drop('label event for another label');
    case 'check_suite':
    case 'check_run':
    case 'workflow_run': {
      if (action !== 'completed') return drop(`${event} ${action || '?'} is ignored`);
      const subject = obj(payload[event]);
      const branch = str(subject?.head_branch) || str(obj(subject?.check_suite)?.head_branch);
      return QUEUE_BRANCH.test(branch) ? keep(`${event} completed on a queue ref`) : drop(`${event} on another branch`);
    }
    default:
      return drop(`event ${event} is not used by the planner`);
  }
}

/** Parses a verified body; null when it is not a JSON object. */
export function parsePayload(body: Uint8Array): Obj | null {
  try {
    return obj(JSON.parse(new TextDecoder().decode(body)));
  } catch {
    return null;
  }
}
