/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, settle, type } from '@/test/render.js';
import { jsonResponse } from '@/test/fetch-stub.js';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { useLayerAutomationReview } from '@/lib/layers/automation-review';
import { computeLayerId, setProvenance, type IfcxFile } from '@ifc-lite/ifcx';
import type { MergeConflict } from '@ifc-lite/merge';
import { LayerMergeSection } from './LayerMergeSection.js';

function createCandidateLayer(intent: string): IfcxFile {
  const draft: IfcxFile = {
    header: { id: '', ifcxVersion: '1', dataVersion: '1', author: 'test', timestamp: '2026-09-20T00:00:00Z' },
    imports: [],
    schemas: {},
    data: [],
  };
  const withProvenance = setProvenance(draft, {
    v: 1,
    author: { kind: 'human', principal: 'tester' },
    intent,
    created: '2026-09-20T00:00:00Z',
    base: null,
    parents: [],
    scope_claim: [],
    identity_map: [],
    checks: [],
    merge: null,
    signatures: [],
  });
  return { ...withProvenance, header: { ...withProvenance.header, id: computeLayerId(withProvenance) } };
}

interface MergeResolutionPayload {
  path: string;
  component_key?: string;
  choice: string;
  attributes?: Record<string, unknown>;
}

interface MergeRequest {
  url: string;
  body: {
    candidate?: string;
    preview?: boolean;
    resolutions?: MergeResolutionPayload[];
  };
}

const originalFetch = globalThis.fetch;
let reviewSeq = 0;

beforeEach(() => {
  localStorage.setItem('ifc-lite:collab:server-url', 'ws://registry.test');
  useViewerStore.setState({ layerStack: [], collabSelfToken: null });
});

afterEach(() => {
  cleanup();
  mock.restoreAll();
  globalThis.fetch = originalFetch;
  localStorage.removeItem('ifc-lite:collab:server-url');
  useLayerAutomationReview.setState({ candidate: null });
  for (const item of getToasts()) dismiss(item.id);
});

async function mountPreview(conflicts: MergeConflict[]) {
  const store = await getBrowserLayerStore();
  const candidate = createCandidateLayer(`conflicts candidate ${reviewSeq}`);
  store.storeLayer(candidate);

  const merges: MergeRequest[] = [];
  const warn = mock.method(console, 'warn', () => {});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/refs')) {
      return jsonResponse({ refs: { main: { layers: [] } } });
    }
    if (url.endsWith('/refs/main')) {
      return jsonResponse({ ref: 'main', layers: [] });
    }
    if (url.endsWith('/merge')) {
      const body = JSON.parse(String(init?.body)) as MergeRequest['body'];
      merges.push({ url, body });
      if (body.preview) {
        return jsonResponse({ status: 'conflicts', conflicts });
      }
      return jsonResponse({ status: 'merged', merge_layer: 'merged-layer-01' });
    }
    if (url.endsWith('/reviews') && init?.method === 'GET') {
      return jsonResponse({ reviews: [] });
    }
    // pushLayer: the candidate is published before preview and merge.
    return jsonResponse({ id: candidate.header.id });
  }) as typeof globalThis.fetch;

  const ui = render(<LayerMergeSection />);
  await settle();

  act(() => {
    useLayerAutomationReview.setState({
      candidate: {
        id: `conflicts-review-${++reviewSeq}`,
        candidateId: candidate.header.id,
        refName: 'main',
        action: 'merge',
        entity: '',
        title: '',
        description: '',
        withViewpoint: false,
      },
    });
  });
  await settle();

  const findButton = (key: Parameters<typeof resolve>[0]) =>
    [...ui.querySelectorAll('button')].find((el) => el.textContent?.trim() === resolve(key).trim());

  const previewButton = findButton('layersPanel.merge.previewButton');
  assert.ok(previewButton, 'expected Preview button');
  click(previewButton);
  await settle();
  // The review section lists reviews on mount, and a malformed listing only
  // warns, so mounting and previewing must log no warnings at all. The stub
  // once answered the listing with { id } (#13609 review).
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [], 'the review listing loads');
  warn.mock.restore();

  return { ui, merges, findButton };
}

describe('LayerMergeSection: conflict row editing, bulk selection, and delete warnings', () => {
  it('validates edited replacement JSON before enabling merge and submits parsed attributes', async () => {
    const { ui, merges, findButton } = await mountPreview([
      {
        kind: 'concurrent-edit',
        path: '/model/wall-1',
        componentKey: 'pset:Pset_WallCommon',
        ours: { hash: 'h-ours', attributes: { FireRating: '60' } },
        theirs: { hash: 'h-theirs', attributes: { FireRating: '90' } },
      },
    ]);

    const editButton = findButton('layersPanel.merge.editOption');
    assert.ok(editButton, 'expected Edit option button');
    click(editButton);

    const textarea = ui.querySelector<HTMLTextAreaElement>(
      `textarea[aria-label="${resolve('layersPanel.merge.replacementAriaLabel', { path: '/model/wall-1' })}"]`,
    );
    assert.ok(textarea, 'expected replacement attribute textarea');

    type(textarea, '{bad');
    assert.equal(ui.textContent?.includes(resolve('layersPanel.merge.replacementInvalid')), true);
    const executeDisabled = findButton('layersPanel.merge.mergeWithResolutionsButton');
    assert.ok(executeDisabled?.hasAttribute('disabled'));

    type(textarea, '{"FireRating":"120"}');
    assert.equal(ui.textContent?.includes(resolve('layersPanel.merge.replacementInvalid')), false);
    const executeEnabled = findButton('layersPanel.merge.mergeWithResolutionsButton');
    assert.ok(executeEnabled);
    assert.equal(executeEnabled.hasAttribute('disabled'), false);

    click(executeEnabled);
    await settle();

    const executed = merges.filter((m) => m.body.preview !== true);
    assert.equal(executed.length, 1);
    assert.deepEqual(executed[0]?.body.resolutions, [
      {
        path: '/model/wall-1',
        component_key: 'pset:Pset_WallCommon',
        choice: 'edited',
        attributes: { FireRating: '120' },
      },
    ]);
  });

  it('supports per-componentKey group selection and all-ours bulk actions', async () => {
    const { ui, findButton } = await mountPreview([
      {
        kind: 'concurrent-edit',
        path: '/model/w1',
        componentKey: 'pset:Pset_WallCommon',
        ours: { hash: 'h-ours', attributes: { A: 1 } },
        theirs: { hash: 'h-theirs', attributes: { A: 2 } },
      },
      {
        kind: 'concurrent-edit',
        path: '/model/w2',
        componentKey: 'pset:Pset_WallCommon',
        ours: { hash: 'h-ours', attributes: { B: 1 } },
        theirs: { hash: 'h-theirs', attributes: { B: 2 } },
      },
      {
        kind: 'concurrent-edit',
        path: '/model/d1',
        componentKey: 'pset:Other',
        ours: { hash: 'h-ours', attributes: { C: 1 } },
        theirs: { hash: 'h-theirs', attributes: { C: 2 } },
      },
    ]);

    const groupLabel = ui.querySelector('[title="pset:Pset_WallCommon"]');
    const groupBar = groupLabel?.parentElement;
    assert.ok(groupBar, 'expected Pset_WallCommon bulk group');
    const groupTheirs = [...groupBar.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === resolve('layersPanel.merge.theirsOption').trim(),
    );
    assert.ok(groupTheirs, 'expected per-group Theirs button');
    click(groupTheirs);

    const pressedAfterGroup = [...ui.querySelectorAll('button[aria-pressed="true"]')].map((el) =>
      el.textContent?.trim(),
    );
    assert.deepEqual(pressedAfterGroup, [
      resolve('layersPanel.merge.theirsOption').trim(),
      resolve('layersPanel.merge.theirsOption').trim(),
    ]);
    assert.equal(findButton('layersPanel.merge.mergeWithResolutionsButton')?.hasAttribute('disabled'), true);

    const allOurs = findButton('layersPanel.merge.allOurs');
    assert.ok(allOurs, 'expected all-ours bulk button');
    click(allOurs);

    const pressedAfterAll = [...ui.querySelectorAll('button[aria-pressed="true"]')].map((el) =>
      el.textContent?.trim(),
    );
    assert.deepEqual(pressedAfterAll, [
      resolve('layersPanel.merge.oursOption').trim(),
      resolve('layersPanel.merge.oursOption').trim(),
      resolve('layersPanel.merge.oursOption').trim(),
    ]);
    assert.equal(findButton('layersPanel.merge.mergeWithResolutionsButton')?.hasAttribute('disabled'), false);
  });

  it('shows descendant subtree warnings on delete conflicts and hides Edit without a componentKey', async () => {
    const { ui } = await mountPreview([
      {
        kind: 'modify-vs-delete',
        path: '/model/w2',
        subtree: ['/building/wall/sub1', '/building/wall/sub2'],
        ours: { hash: 'h-ours', attributes: { Name: 'W2' } },
      },
    ]);

    const rowButtons = [...ui.querySelectorAll('button[aria-pressed]')].map((el) => el.textContent?.trim());
    assert.deepEqual(rowButtons, [
      resolve('layersPanel.merge.oursOption').trim(),
      resolve('layersPanel.merge.theirsOption').trim(),
    ]);
    assert.equal(
      ui.textContent?.includes(
        resolve('layersPanel.merge.deleteCarries', {
          count: 2,
          countDisplay: '2',
          list: 'sub1, sub2',
        }),
      ),
      true,
    );
  });
});
