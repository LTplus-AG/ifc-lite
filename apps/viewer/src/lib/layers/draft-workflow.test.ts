/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12217: re-composing a published draft is a primary load, which a running
 * workflow refuses. The draft publish must refuse before it clears the
 * pending edits, or the refusal loses them with no layer to show for it.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { publishLocalLayerDraft } from './draft-workflow.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

it('a draft publish during a running workflow refuses before clearing the pending edits', async () => {
  const pending = { modelId: 'm', entityId: 1, attributeName: 'Name' };
  useViewerStore.setState({ undoStacks: new Map([['m', [pending as never]]]), dirtyModels: new Set(['m']) });
  cleanups.push(() => useViewerStore.setState({ undoStacks: new Map(), dirtyModels: new Set() }));
  const run = startWorkflowRun();
  cleanups.push(() => run.release());
  let recomposed = 0;

  await assert.rejects(
    publishLocalLayerDraft('viewer', 'intent', 'author', { addIfcxOverlays: async () => { recomposed += 1; return 'loaded' as const; } }),
    /workflow is running/,
  );

  assert.equal(recomposed, 0);
  assert.equal(useViewerStore.getState().undoStacks.get('m')?.length, 1, 'the pending edit survives the refusal');
  assert.ok(useViewerStore.getState().dirtyModels.has('m'));
});
