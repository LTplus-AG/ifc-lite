/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The gate's own test: each planted line is the shape one of the real copies
 * had before #12214 consolidated them, so a gate that stops firing on any of
 * them fails here first.
 *
 * Run: `node --test scripts/check-yield-copies.test.mjs`
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CANONICAL, EXCEPTIONS, HINT, scanRepo, scanText } from './check-yield-copies.mjs';

/** Lines lifted from the copies that existed before #12214. */
const REAL_COPIES = [
  ['an inline yield (property-extractor.ts)', 'await new Promise(resolve => setTimeout(resolve, 0));'],
  ['an inline yield with a short resolver (merged-exporter.ts)', 'await new Promise(r => setTimeout(r, 0));'],
  ['a typed inline yield (useIfcCache.ts)', 'await new Promise<void>((resolve) => setTimeout(resolve, 0));'],
  ['a block-bodied inline yield (model-open-tools.ts)', 'await new Promise((resolve) => { setTimeout(resolve, 0); });'],
  ['a yield bound to a const (gaussian-pack.ts)', 'const yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));'],
  ['the body of a multi-line timer copy (geometry-native.ts)', '    globalThis.setTimeout(resolve, 0);'],
  ['a guarded timer fallback (sceneSnapshotWrite.ts)', "if (typeof MessageChannel === 'undefined') { setTimeout(resolve, 0); return; }"],
  ['a setImmediate fallback (tier1-index.ts)', '      setImmediate(() => resolve());'],
  ['a MessageChannel copy (validator.ts)', '    channel.port2.postMessage(null);'],
  ['the scheduler type declaration every scheduler copy had', '    scheduler?: { yield?: () => Promise<void> };'],
  ['the scheduler feature test (parser)', "  if (typeof maybeScheduler?.yield === 'function') {"],
  ['a one-line yield with an unconventional resolver name', 'await new Promise((ok) => setTimeout(ok, 0));'],
  ['a resolver called with a value', 'await new Promise(resolve => setTimeout(() => resolve(undefined), 0));'],
  ['a resolver called with a value on its own line', '    setTimeout(() => resolve(true), 0);'],
  ['an empty-string MessageChannel post', "    mc.port2.postMessage('');"],
  ['a negated feature test', "  if (typeof scheduler?.yield !== 'function') return fallback();"],
  ['a truthiness feature test', '  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();'],
  ['an `in` feature test', "  if ('yield' in scheduler) return scheduler.yield();"],
  ['a background-priority task (prepare-plan.ts)', "    ? host.scheduler.postTask(() => undefined, { priority: 'background' })"],
];

for (const [label, line] of REAL_COPIES) {
  test(`fires on ${label}`, () => {
    const hits = scanText('apps/viewer/src/lib/some/new-loop.ts', `async function run() {\n${line}\n}\n`);
    assert.equal(hits.length, 1, `gate missed: ${line}`);
    assert.equal(hits[0].line, 2, 'reports the offending line number');
  });
}

test('does not fire on deferrals, sleeps, canonical calls or prose', () => {
  const source = [
    'setTimeout(startDataModelParsing, 0);',
    "const timer = setTimeout(() => done(new Error('late')), Math.max(0, deadline - Date.now()));",
    'const handle = setTimeout(task, 0);',
    'await new Promise((resolve) => setTimeout(resolve, 250));',
    'await yieldToTask();',
    'await yieldToEventLoop();',
    '// scheduler.yield() continuations run ahead of queued renders.',
    'worker.postMessage({ type: "start" });',
    'port.postMessage(payload);',
    'pool.postTask(job);',
  ].join('\n');
  assert.deepEqual(scanText('apps/viewer/src/probe.ts', source), []);
});

function syntheticRepo(overrides, exceptions = []) {
  const padding = Array.from({ length: 120 }, (_, index) => `packages/pad/src/p${index}.ts`);
  const files = [...new Set([...padding, ...Object.keys(overrides)])];
  return scanRepo(files, (file) => overrides[file] ?? '', exceptions);
}

test('the canonical module is exempt', () => {
  const source = 'channel.port2.postMessage(null);\nreturn new Promise<void>((resolve) => setTimeout(resolve, 0));';
  assert.deepEqual(syntheticRepo({ [CANONICAL]: source }).violations, []);
});

test('an exception excuses only its exact line, not a new copy beside it', () => {
  const entry = { file: 'packages/a/src/x.ts', text: 'await new Promise(r => setTimeout(r, 0));', reason: 'probe' };
  const result = syntheticRepo(
    { 'packages/a/src/x.ts': 'await new Promise(r => setTimeout(r, 0));\nawait new Promise((r) => setTimeout(r, 0));' },
    [entry],
  );
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].line, 2);
  assert.deepEqual(result.stale, []);
});

test('an exception excuses one occurrence, so a pasted duplicate of the same line fails', () => {
  const entry = { file: 'packages/a/src/x.ts', text: 'await new Promise(r => setTimeout(r, 0));', reason: 'probe' };
  const line = 'await new Promise(r => setTimeout(r, 0));';
  const result = syntheticRepo({ 'packages/a/src/x.ts': `${line}\n${line}` }, [entry]);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].line, 2);
});

test('an exception whose line is gone is reported stale', () => {
  const entry = { file: 'packages/a/src/x.ts', text: 'await new Promise(r => setTimeout(r, 0));', reason: 'probe' };
  assert.deepEqual(syntheticRepo({ 'packages/a/src/x.ts': 'await yieldToTask();' }, [entry]).stale, [entry]);
});

test('refuses to pass on a vacuous file list', () => {
  assert.throws(() => scanRepo(['a.ts'], () => ''), /suspiciously small/);
});

test('every exception carries a reason and the hint names the canonical helpers', () => {
  for (const entry of EXCEPTIONS) assert.ok(entry.reason && entry.reason.length > 20, entry.file);
  assert.match(HINT, /@ifc-lite\/data/);
  assert.match(HINT, /yieldToTask/);
});
