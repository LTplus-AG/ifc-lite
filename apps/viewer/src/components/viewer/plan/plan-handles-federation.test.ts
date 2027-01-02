// SPDX-License-Identifier: MPL-2.0
import '@/test/setup-dom.js';
import { readFile } from 'node:fs/promises';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { buildStoreyWorkplane, isWorkplane } from '@/lib/commands/modeling/workplane';
import { selectedPlanHandles } from './plan-handles';

it('#15259 a federated window reads only its own model’s local fill and void relationships', async () => {
  const step = await readFile(new URL('../../../../public/samples/hello-wall.ifc', import.meta.url), 'utf8');
  const firstView = await seedModelingSession({ step });
  const first = useViewerStore.getState().models.get(MODEL_ID)!;
  const handles = (modelId: string) => {
    const state = useViewerStore.getState();
    state.setSelectedEntityId(toGlobalIdFromModels(state.models, modelId, 1262));
    assert.ok(state.enterModelWorkspace({ modelId, storeyId: 42 }));
    const current = useViewerStore.getState();
    const plane = buildStoreyWorkplane(current, modelId, 42, 0);
    assert.ok(isWorkplane(plane));
    return selectedPlanHandles(current, plane);
  };
  try {
    const single = handles(MODEL_ID);
    assert.deepEqual(single.map(h => h.kind), ['slide']);
    useViewerStore.getState().exitModelWorkspace();
    const secondView = await seedModelingSession({ step });
    const second = { ...useViewerStore.getState().models.get(MODEL_ID)!, id: 'other', idOffset: 1_000_000 };
    useViewerStore.setState({
      models: new Map([[MODEL_ID, first], [second.id, second]]),
      mutationViews: new Map([[MODEL_ID, firstView], [second.id, secondView]]),
    });
    firstView.deleteEntity(1334);
    assert.deepEqual(handles(second.id), single);
    assert.ok(handles(MODEL_ID).every(h => h.kind !== 'slide'));
    secondView.deleteEntity(1328);
    assert.ok(handles(second.id).every(h => h.kind !== 'slide'));
  } finally {
    useViewerStore.getState().exitModelWorkspace();
  }
});
