/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { DEFAULT_SETUP_STEPS, PolicyError, parsePolicy, parsePolicyData } from '../src/core/policy.js';
import { POLICY_TEXT, rawFixturePolicy } from './helpers.js';

const DELETE = Symbol('delete');

/** Returns the committed policy data with the value at a dotted path replaced (or deleted). */
function mutate(path: string, value: unknown): unknown {
  const d = rawFixturePolicy();
  const keys = path.split('.');
  let node = d;
  for (const k of keys.slice(0, -1)) node = node[k] as Record<string, unknown>;
  const last = keys[keys.length - 1];
  if (value === DELETE) delete node[last];
  else node[last] = value;
  return d;
}

function rejects(data: unknown, path: string): void {
  expect(() => parsePolicyData(data)).toThrow(PolicyError);
  try {
    parsePolicyData(data);
  } catch (err) {
    expect((err as PolicyError).path).toBe(path);
  }
}

describe('parsePolicy: the committed .github/queue-bot.yml', () => {
  it('parses into the typed policy', () => {
    const p = parsePolicy(POLICY_TEXT);
    expect(p.version).toBe(1);
    expect(p.base).toBe('main');
    expect(p.labels).toEqual({ queue: ['queue', 'mergify-trial'], hold: 'queue:hold', hotfix: 'queue:hotfix', halt: 'grok-bot:halt' });
    expect(p.controlIssue).toBe(0);
    expect(p.readiness).toEqual({
      requiredPrChecks: ['CLA', 'PR review signal'],
      requireReviewPostedAtHead: false,
      requireZeroUnresolvedThreads: true,
      viewerSelectionStatus: 'PR viewer selection',
      coderabbitBlocking: 'risk_high_only',
      workflowChanges: 'require_maintainer_confirm',
    });
    expect(p.maintainers).toEqual(['louistrue']);
    expect(p.queueRef.prefix).toBe('queue/main/');
    expect(p.queueRef.requiredChecks).toHaveLength(3);
    expect(p.batching).toEqual({ maxSize: 5, minSize: 1, adaptiveBelowFailureRate: 0.95, parallel: 4 });
    expect(p.singletons.paths).toEqual([]);
    expect(p.failure.infraBreakerConsecutive).toBe(2);
    expect(p.failure.rerunFlakeOnce).toBe(true);
    expect(p.failure.rerunUnclassifiedOnce).toBe(false); // a real failure ejects at once on ifc-lite
    expect(p.failure.flakeSignatures.length).toBeGreaterThan(0); // tuned on real queue failures, see test/classify
    expect(p.failure.flakeSignatures).toContain('not published: SkippedConcurrentWriter');
    expect(p.failure.setupSteps).toEqual([...DEFAULT_SETUP_STEPS]);
    expect(p.hooks.admit).toEqual({ deadlineS: 120, default: 'admit' });
    expect(p.hooks.admitHighRisk).toEqual({ deadlineS: null, default: 'hold' });
    expect(p.hooks.classifyUnknown).toEqual({ deadlineS: 300, default: 'pr' });
    expect(p.train).toEqual({ weeklyCron: '0 9 * * 2', lane: 'release' });
    expect(p.grok.relayEvents).toContain('decision.requested');
    expect(p.merge).toEqual({ method: 'squash', message: { title: 'pr-title', body: 'pr-body', trailers: ['co-authored-by'] } });
  });

  it('keeps the regex escapes from YAML', () => {
    const p = parsePolicyData(rawFixturePolicy());
    expect(p.failure.infraSignatures).toContain('HTTP 5\\d\\d');
    expect(new RegExp(p.failure.infraSignatures[3]).test('HTTP 503')).toBe(true);
  });
});

describe('parsePolicy: strictness', () => {
  it('rejects an unknown top-level key', () => rejects(mutate('queue_conditions', []), '$.queue_conditions'));
  it('rejects an unknown nested key', () => rejects(mutate('readiness.require_approval', true), '$.readiness.require_approval'));
  it('rejects a typo in a hook name', () => rejects(mutate('hooks.admitt', [120, 'admit']), '$.hooks.admitt'));
  it('rejects a missing required key', () => rejects(mutate('queue_ref', DELETE), '$.queue_ref'));
  it('rejects another version', () => rejects(mutate('version', 2), '$.version'));
  it('rejects a string where a boolean is expected', () =>
    rejects(mutate('readiness.require_review_posted_at_head', 'yes'), '$.readiness.require_review_posted_at_head'));
  it('rejects a string for rerun_unclassified_once', () =>
    rejects(mutate('failure.rerun_unclassified_once', 'true'), '$.failure.rerun_unclassified_once'));
  it('defaults the optional switches when absent', () => {
    const data = mutate('readiness.require_review_posted_at_head', DELETE) as { failure: Record<string, unknown> };
    delete data.failure.rerun_unclassified_once;
    const p = parsePolicyData(data);
    expect(p.readiness.requireReviewPostedAtHead).toBe(false);
    expect(p.failure.rerunUnclassifiedOnce).toBe(false);
  });
  it('defaults min_size to 1 when absent', () =>
    expect(parsePolicyData(mutate('batching.min_size', DELETE)).batching.minSize).toBe(1));
  it('accepts min_size equal to max_size', () =>
    expect(parsePolicyData(mutate('batching.min_size', 5)).batching.minSize).toBe(5));
  it.each([0, 1.5, 6, '3', null])('rejects invalid min_size %s', (size) =>
    rejects(mutate('batching.min_size', size), '$.batching.min_size'));
  it('rejects parallel 0', () => rejects(mutate('batching.parallel', 0), '$.batching.parallel'));
  it('rejects a fractional timeout', () => rejects(mutate('queue_ref.batch_timeout_min', 1.5), '$.queue_ref.batch_timeout_min'));
  it('rejects a failure rate above 1', () =>
    rejects(mutate('batching.adaptive_below_failure_rate', 1.5), '$.batching.adaptive_below_failure_rate'));
  it('rejects a prefix without trailing slash', () => rejects(mutate('queue_ref.prefix', 'queue/main'), '$.queue_ref.prefix'));
  it('rejects an empty required_checks list', () => rejects(mutate('queue_ref.required_checks', []), '$.queue_ref.required_checks'));
  it('defaults fail_fast_jobs to none (fail fast off) when absent', () =>
    expect(parsePolicyData(mutate('queue_ref.fail_fast_jobs', DELETE)).queueRef.failFastJobs).toEqual([]));
  it('reads a fail_fast_jobs list', () =>
    expect(parsePolicyData(mutate('queue_ref.fail_fast_jobs', ['Lint', 'Node tests (shard */4)'])).queueRef.failFastJobs).toEqual(['Lint', 'Node tests (shard */4)']));
  it('rejects a fail_fast_jobs value that is not a list', () => rejects(mutate('queue_ref.fail_fast_jobs', 'Lint'), '$.queue_ref.fail_fast_jobs'));
  it('rejects a duplicate fail_fast_jobs entry', () => rejects(mutate('queue_ref.fail_fast_jobs', ['Lint', 'Lint']), '$.queue_ref.fail_fast_jobs'));
  it('rejects an empty fail_fast_jobs entry', () => rejects(mutate('queue_ref.fail_fast_jobs', ['']), '$.queue_ref.fail_fast_jobs[0]'));
  it('rejects a duplicate label', () => rejects(mutate('labels.queue', ['queue', 'queue']), '$.labels.queue'));
  it('rejects an unknown verdict', () => rejects(mutate('hooks.admit', [120, 'merge']), '$.hooks.admit[1]'));
  it('rejects a default that is another hook\'s verdict (it would leave the PR waiting forever)', () => {
    rejects(mutate('hooks.admit', [120, 'go']), '$.hooks.admit[1]');
    rejects(mutate('hooks.admit_high_risk', [null, 'flake']), '$.hooks.admit_high_risk[1]');
    rejects(mutate('hooks.classify_unknown', [300, 'admit']), '$.hooks.classify_unknown[1]');
  });
  it('rejects a malformed hook tuple', () => rejects(mutate('hooks.admit', [120]), '$.hooks.admit'));
  it('rejects a negative deadline', () => rejects(mutate('hooks.admit', [-1, 'admit']), '$.hooks.admit[0]'));
  it('rejects an invalid regex signature', () => rejects(mutate('failure.infra_signatures', ['(']), '$.failure.infra_signatures[0]'));
  it('rejects an unknown relay event', () => rejects(mutate('grok.relay_events', ['pr.merged']), '$.grok.relay_events[0]'));
  it('rejects a merge method other than squash', () => rejects(mutate('merge.method', 'rebase'), '$.merge.method'));
  it('rejects a bad cron', () => rejects(mutate('train.weekly_cron', '0 9 * *'), '$.train.weekly_cron'));
  it('rejects a non-mapping root', () => rejects([1, 2], '$'));
  it('rejects an unknown workflow_changes mode', () =>
    rejects(mutate('readiness.workflow_changes', 'block'), '$.readiness.workflow_changes'));
  it('rejects a maintainers value that is not a list', () => rejects(mutate('maintainers', 'louistrue'), '$.maintainers'));
  it('rejects require_maintainer_confirm with no maintainer', () => rejects(mutate('maintainers', []), '$.maintainers'));
  it('fails closed: without workflow_changes the hold still applies and needs a maintainer', () => {
    rejects(mutate('maintainers', DELETE), '$.maintainers');
    expect(parsePolicyData(mutate('readiness.workflow_changes', DELETE)).readiness.workflowChanges).toBe('require_maintainer_confirm');
  });
  it('workflow_changes: allow needs no maintainer', () => {
    const data = mutate('readiness.workflow_changes', 'allow') as Record<string, unknown>;
    delete data.maintainers;
    const p = parsePolicyData(data);
    expect(p.readiness.workflowChanges).toBe('allow');
    expect(p.maintainers).toEqual([]);
  });

  it('accepts the optional failure keys', () => {
    const data = mutate('failure.flake_signatures', ['ECONNRESET']) as { failure: Record<string, unknown> };
    data.failure.setup_steps = ['Set up job'];
    data.failure.rerun_unclassified_once = true;
    const p = parsePolicyData(data);
    expect(p.failure.flakeSignatures).toEqual(['ECONNRESET']);
    expect(p.failure.setupSteps).toEqual(['Set up job']);
    expect(p.failure.rerunUnclassifiedOnce).toBe(true);
  });

  it('rejects duplicate keys and broken YAML text', () => {
    expect(() => parsePolicy(`${POLICY_TEXT}\nversion: 1\n`)).toThrow(PolicyError);
    expect(() => parsePolicy('version: [1')).toThrow(/invalid YAML/);
  });
});
