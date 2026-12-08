/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The window-message bridge a host uses with a stock build: views, clash runs
 * and decisions go to exactly the configured origin, requests are read only
 * from the embedding window at that origin, and a saved view and a decision
 * round-trip through it. Driven through the real handle calls.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { clashReviewKey, type Clash, type ClashResult } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { applyStartView, applyView, reportStartView, trackStartView, captureView, onViewSaved, resetHostViewsForTests, saveViewToHost } from '@/lib/host-view/host-view-bridge';
import { onClashRunComplete } from '@/lib/clash/host-run-listeners';
import { notifyClashRunComplete } from '@/lib/clash/host-run-document';
import { onClashDecision, resetClashDecisionsForTests } from '@/lib/clash/host-decisions';
import { applyClashDecisions } from '@/lib/clash/host-decisions-apply';
import { submitClashRunToHost } from '@/lib/clash/host-run-submit';
import { parseViewerRuntimeConfig, ViewerConfigError } from '@/lib/features/runtime-config';
import { startHostBridge, type BridgeEnvironment } from './post-message-bridge';

const HOST = 'https://host.example';
const SHA = 'a'.repeat(64);
const handle = { applyView, captureView, onViewSaved, onClashRunComplete, onClashDecision, applyClashDecisions };
const clash: Clash = {
  id: 'r1:arch:struct',
  a: { key: '0K7w7JN4X3Ae9wq8z_zF2v', ref: 10, model: 'arch', tag: 'IfcWall' },
  b: { key: '1hOSvn6df7F8_7GcBWlRGQ', ref: 20, model: 'struct', tag: 'IfcBeam' },
  rule: 'r1', status: 'hard', distance: -0.02, distanceKind: 'estimate',
  point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
};
const result: ClashResult = {
  clashes: [clash],
  summary: { total: 1, byRule: {}, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
  rulesRun: [{ id: 'r1', name: 'Walls vs beams', a: 'IfcWall*', b: 'IfcBeam*', mode: 'hard' }],
  settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
};
const models = new Map([['arch', { id: 'arch', name: 'arch.ifc' }], ['struct', { id: 'struct', name: 'struct.ifc' }]]);
const federation = { id: 'f', slots: [
  { slot: 'arch', label: 'Architecture', sha256: SHA, bytes: 1, name: 'arch.ifc', visible: true },
  { slot: 'struct', label: 'Structure', sha256: 'b'.repeat(64), bytes: 1, name: 'struct.ifc', visible: true },
] };

interface Posted { message: { source: string; type: string; payload: Record<string, unknown> }; origin: string }
let posted: Posted[];
let deliver: (event: { origin: string; source: unknown; data: unknown }) => void;
let stop: () => void;
let camera: Camera;
const hashes = new Map<string, string>();
const parent = { postMessage: (message: unknown, origin: string) => { posted.push({ message: message as Posted['message'], origin }); } };
const env: BridgeEnvironment = { target: parent, listen: (listener) => { deliver = listener; return () => {}; } };
const ofType = (type: string) => posted.filter((p) => p.message.type === type).map((p) => p.message.payload);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Wait for the n-th reply: apply-view waits for loads and frames, so fixed ticks are not enough. */
async function replies(n: number) {
  for (let i = 0; i < 200 && ofType('reply').length < n; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  return ofType('reply');
}

beforeEach(() => {
  posted = [];
  hashes.clear(); hashes.set('arch', SHA); hashes.set('struct', 'b'.repeat(64));
  resetHostViewsForTests();
  camera = new Camera();
  camera.setPosition(0, 4, 10);
  camera.setTarget(0, 0, 0);
  setGlobalRendererRef({ current: { getCamera: () => camera } as unknown as Renderer });
  useViewerStore.setState({ models: new Map(), geometryResult: null, ifcDataStore: null, hiddenEntities: new Set(), isolatedEntities: null, clashReviews: new Map(), clashResult: null });
  stop = startHostBridge({ origin: HOST }, handle, federation, (id) => hashes.get(id) ?? null, env);
});

afterEach(() => {
  stop();
  setGlobalRendererRef(null);
  resetHostViewsForTests();
  resetClashDecisionsForTests();
});

describe('host window-message bridge', () => {
  it('says it is ready, to the configured origin only, and offers Save view', () => {
    assert.deepEqual(posted, [{ message: { source: 'ifc-lite-viewer', version: 1, type: 'ready', payload: { clashRuns: 'on-submit' } }, origin: HOST }]);
  });

  it('round-trips a saved view: Save view posts it, apply-view applies it and replies', async () => {
    await saveViewToHost();
    const [saved] = ofType('view-saved');
    assert.equal(saved.ok, true);
    const view = saved.view as { camera: { position: number[] } };
    assert.deepEqual(view.camera.position.map((n) => Math.round(n * 1e6) / 1e6), [0, -10, 4], 'the fixture camera, Z up');
    camera.setPosition(30, 12, -8); // move away, so the apply must put it back
    deliver({ origin: HOST, source: parent, data: { target: 'ifc-lite-viewer', id: 7, type: 'apply-view', payload: view } });
    assert.deepEqual(await replies(1), [{ id: 7, ok: true, result: { applied: { models: [], hidden: 0, isolated: null }, missingModels: [], missingElements: 0, skippedElements: [] } }]);
    deliver({ origin: HOST, source: parent, data: { target: 'ifc-lite-viewer', id: 8, type: 'capture-view' } });
    const again = (await replies(2))[1];
    assert.equal(again.ok, true);
    assert.deepEqual((again.result as typeof view).camera.position.map((n) => Math.round(n * 1e6) / 1e6), view.camera.position.map((n) => Math.round(n * 1e6) / 1e6));
  });

  it('pins a slot only when the open model holds that slot\'s result (slot id and hash)', async () => {
    hashes.set('struct', 'c'.repeat(64)); // struct holds another result than its slot names
    await notifyClashRunComplete(result, { models, presets: [], exclusions: new Set(), exclusionRules: [], tagInputs: null, rules: [], elementTypes: [] });
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    await submitClashRunToHost();
    const [run] = ofType('clash-run');
    const document = run.document as { manifest: { slots: Array<{ slot: string; sha256: string | null }> } };
    assert.deepEqual(document.manifest.slots.map((s) => [s.slot, s.sha256]), [['arch', SHA], ['struct', null]]);
  });

  it('hands over a start-view outcome reached before the bridge listened', () => {
    stop(); // no bridge listening
    reportStartView({ state: 'failed', error: 'load failed early' });
    posted = [];
    stop = startHostBridge({ origin: HOST }, handle, federation, (id) => hashes.get(id) ?? null, env);
    assert.deepEqual(ofType('start-view'), [{ state: 'failed', error: 'load failed early' }]);
  });

  it('reports a start view whose load was refused (no WebGPU) as refused, once, and never applies it later', async () => {
    const VIEW = { version: 1 as const, camera: { projection: 'perspective' as const, position: [0, 0, 10] as [number, number, number], direction: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] } };
    const tracker = trackStartView(VIEW, () => ({ state: 'complete' }));
    tracker.refused();
    tracker.refused();
    tracker.loaded(); // a Retry that loads afterwards
    tracker.failed(new Error('late'));
    await settle(); await settle();
    assert.deepEqual(ofType('start-view'), [{ state: 'refused', reason: 'webgpu-unavailable' }]);
  });

  it('ends every way a start view can end with exactly one outcome', async () => {
    const VIEW = { version: 1 as const, camera: { projection: 'perspective' as const, position: [0, 0, 10] as [number, number, number], direction: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] } };
    trackStartView(VIEW, () => ({ state: 'none' })).loaded(); // superseded by the time the models settled
    const failing = trackStartView(VIEW, () => ({ state: 'complete' }));
    failing.failed(new Error('load failed')); failing.dropped();
    trackStartView(VIEW, () => ({ state: 'complete' })).dropped();
    trackStartView(undefined, () => ({ state: 'complete' })).refused(); // no configured view: nothing to report
    assert.deepEqual(ofType('start-view'), [{ state: 'dropped' }, { state: 'failed', error: 'load failed' }, { state: 'dropped' }]);
  });

  it('hands over every start-view outcome reached before the bridge listened, in order', () => {
    stop(); // no bridge listening
    reportStartView({ state: 'dropped' }); // the configured request, replaced
    reportStartView({ state: 'failed', error: 'the next one failed' });
    posted = [];
    stop = startHostBridge({ origin: HOST }, handle, federation, (id) => hashes.get(id) ?? null, env);
    assert.deepEqual(ofType('start-view'), [{ state: 'dropped' }, { state: 'failed', error: 'the next one failed' }]);
  });

  it('tells the host about a start view that ended before it could apply', () => {
    reportStartView({ state: 'dropped' });
    reportStartView({ state: 'failed', error: 'load failed' });
    assert.deepEqual(ofType('start-view'), [{ state: 'dropped' }, { state: 'failed', error: 'load failed' }]);
  });

  it('tells the host how the configured start view went, partial included', async () => {
    await applyStartView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] } }, () => ({ state: 'partial', missingSlots: ['struct'] }));
    const [outcome] = ofType('start-view');
    assert.deepEqual([outcome.state, outcome.missingSlots], ['partial', ['struct']]);
  });

  it('ignores messages from another origin or window, and answers an unknown request with an error', async () => {
    deliver({ origin: 'https://evil.example', source: parent, data: { target: 'ifc-lite-viewer', id: 1, type: 'capture-view' } });
    deliver({ origin: HOST, source: {}, data: { target: 'ifc-lite-viewer', id: 2, type: 'capture-view' } });
    deliver({ origin: HOST, source: parent, data: { target: 'ifc-lite-viewer', id: 3, type: 'delete-everything' } });
    await replies(1); await settle();
    assert.deepEqual(ofType('reply'), [{ id: 3, ok: false, error: 'unknown message type "delete-everything"' }]);
  });

  it('sends a submitted run pinned to the federation slots, and each decision with its finding; host decisions come back silently', async () => {
    await notifyClashRunComplete(result, { models, presets: [], exclusions: new Set(), exclusionRules: [], tagInputs: null, rules: [], elementTypes: [] });
    assert.deepEqual(ofType('clash-run'), [], 'on-submit by default: nothing at publish');
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    assert.equal(await submitClashRunToHost(), 'submitted');
    const [run] = ofType('clash-run');
    const document = run.document as { manifest: { slots: Array<{ slot: string; sha256: string | null }> }; findings: Array<{ id: string; key: string }> };
    assert.deepEqual(document.manifest.slots.map((s) => [s.slot, s.sha256]), [['arch', SHA], ['struct', 'b'.repeat(64)]]);
    assert.deepEqual(run.missingSlots, [], 'every configured slot is covered');

    useViewerStore.getState().setClashReview(clashReviewKey(clash), { status: 'accepted', disposition: 'ignored', comment: 'sleeve' });
    const [decision] = ofType('clash-decision');
    assert.deepEqual([(decision.review as { status: string }).status, (decision.review as { disposition?: string }).disposition], ['accepted', 'ignored']);
    assert.deepEqual(decision.findings, [{ id: document.findings[0].id, key: document.findings[0].key }]);
    // The bridge is new: its message carries the version 2 document when a decision is Ignored.
    useViewerStore.setState({ clashRawResult: result, clashResult: result });
    assert.equal(await submitClashRunToHost(), 'submitted');
    const ignoredRun = ofType('clash-run').at(-1)!;
    assert.equal((ignoredRun.document as { version: number }).version, 2);

    deliver({ origin: HOST, source: parent, data: { target: 'ifc-lite-viewer', id: 9, type: 'apply-clash-decisions', payload: [{ legacyKey: clashReviewKey(clash), status: 'accepted' }] } });
    assert.deepEqual(await replies(1), [{ id: 9, ok: true, result: { written: 1 } }]);
    assert.equal(ofType('clash-decision').length, 1, 'not echoed back');
    assert.equal(useViewerStore.getState().clashReviews.get(clashReviewKey(clash))?.status, 'accepted');
  });
});

describe('host window-message bridge: every inbound request is checked', () => {
  const VIEW = { version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] } };
  const rows: Array<{ name: string; data: Record<string, unknown>; reply: { id: unknown; ok: boolean; error?: RegExp } }> = [
    { name: 'no id', data: { type: 'capture-view' }, reply: { id: null, ok: false, error: /id must be/ } },
    { name: 'an empty id', data: { id: '', type: 'capture-view' }, reply: { id: null, ok: false, error: /id must be/ } },
    { name: 'an object id', data: { id: {}, type: 'capture-view' }, reply: { id: null, ok: false, error: /id must be/ } },
    { name: 'no type', data: { id: 1 }, reply: { id: 1, ok: false, error: /unknown message type undefined/ } },
    { name: 'a BigInt type', data: { id: 11, type: 1n }, reply: { id: 11, ok: false, error: /unknown message type bigint/ } },
    { name: 'an inherited type name', data: { id: 2, type: 'toString' }, reply: { id: 2, ok: false, error: /unknown message type "toString"/ } },
    { name: 'apply-view without a payload', data: { id: 3, type: 'apply-view' }, reply: { id: 3, ok: false, error: /apply-view: payload must be a saved view object/ } },
    { name: 'apply-view with a list', data: { id: 4, type: 'apply-view', payload: [] }, reply: { id: 4, ok: false, error: /apply-view: payload must be a saved view object/ } },
    { name: 'apply-view with a view missing its camera', data: { id: 5, type: 'apply-view', payload: { version: 1 } }, reply: { id: 5, ok: false, error: /Invalid saved view: camera/ } },
    { name: 'apply-view with an unknown version', data: { id: 6, type: 'apply-view', payload: { ...VIEW, version: 2 } }, reply: { id: 6, ok: false, error: /Invalid saved view: version/ } },
    { name: 'capture-view with a payload', data: { id: 7, type: 'capture-view', payload: {} }, reply: { id: 7, ok: false, error: /capture-view: takes no payload/ } },
    { name: 'apply-clash-decisions with an object', data: { id: 8, type: 'apply-clash-decisions', payload: { legacyKey: 'x', status: 'open' } }, reply: { id: 8, ok: false, error: /payload must be a list of decisions/ } },
    { name: 'apply-clash-decisions with a malformed entry', data: { id: 9, type: 'apply-clash-decisions', payload: [{ legacyKey: 'r a b', status: 'maybe' }] }, reply: { id: 9, ok: false, error: /No decision written; malformed entries: \[0\] status/ } },
    { name: 'a well-formed capture-view', data: { id: 'c1', type: 'capture-view' }, reply: { id: 'c1', ok: true } },
    { name: 'a well-formed empty decision list', data: { id: 'd1', type: 'apply-clash-decisions', payload: [] }, reply: { id: 'd1', ok: true } },
  ];
  for (const row of rows) {
    it(`answers ${row.name} ${row.reply.ok ? 'with its result' : 'with an explicit error'}`, async () => {
      deliver({ origin: HOST, source: parent, data: { target: 'ifc-lite-viewer', ...row.data } });
      const [reply] = await replies(1);
      assert.equal(reply.id, row.reply.id);
      assert.equal(reply.ok, row.reply.ok, JSON.stringify(reply));
      if (row.reply.error) assert.match(String(reply.error), row.reply.error);
      else assert.ok('result' in reply);
    });
  }

  it('does not answer messages that are not addressed to the viewer', async () => {
    deliver({ origin: HOST, source: parent, data: { id: 1, type: 'capture-view' } });
    deliver({ origin: HOST, source: parent, data: 'capture-view' });
    await settle(); await settle();
    assert.deepEqual(ofType('reply'), []);
  });
});

describe('host configuration member', () => {
  it('keeps an exact origin and the clash delivery', () => {
    assert.deepEqual(parseViewerRuntimeConfig({ version: 1, host: { origin: HOST, clashRuns: 'every-run' } }, 'https://viewer.example/').host, { origin: HOST, clashRuns: 'every-run' });
    assert.deepEqual(parseViewerRuntimeConfig({ version: 1, host: { origin: 'http://localhost:5173' } }, 'https://viewer.example/').host, { origin: 'http://localhost:5173' });
  });

  for (const origin of ['*', 'https://host.example/', 'https://host.example/path', 'http://host.example', 'javascript:alert(1)', '']) {
    it(`refuses ${JSON.stringify(origin)} as host.origin`, () => {
      assert.throws(() => parseViewerRuntimeConfig({ version: 1, host: { origin } }, 'https://viewer.example/'), ViewerConfigError);
    });
  }
});
