/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BCFTopic, BCFViewpoint } from '@ifc-lite/bcf';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { StoreEditor } from '@ifc-lite/mutations';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { topicElementIds } from '@/lib/charts/datasets/bcf';
import { SAMPLE_MODEL, seedAuthoringSample } from '@/test/authoring-sample-fixture';
import { applyNativeBcfViewpoint } from './apply-viewpoint';
import { captureNativeBcfViewpoint } from './capture-viewpoint';
import { headerFilesForNativeViewpoints } from './header-for-viewpoints';

const renderer = {
  getCamera: () => ({
    getPosition: () => ({ x: 10, y: 5, z: 20 }),
    getTarget: () => ({ x: 0, y: 0, z: 0 }),
    getUp: () => ({ x: 0, y: 1, z: 0 }),
    getFOV: () => Math.PI / 4,
    getProjectionMode: () => 'perspective',
    getOrthoSize: () => 10,
    getAspect: () => 16 / 9,
    getDistance: () => 10,
    setProjectionMode: () => {},
    setPosition: () => {},
    setTarget: () => {},
    setUp: () => {},
    setFOV: () => {},
    setOrthoSize: () => {},
    animateToWithUp: () => Promise.resolve(),
  }),
} as unknown as Renderer;

function buildSampleBytes(wallGuid: string): Uint8Array {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('${wallGuid}',$,'Parsed Wall',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`);
}

describe('BCF viewpoint apply and lookup with overlay, renamed, and deleted entities (#15586)', () => {
  beforeEach(() => {
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
  });

  afterEach(() => {
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
  });

  it('restores selection, isolation, and hide exceptions for StoreEditor-created overlay entities', async () => {
    const parsedGuid = generateIfcGuid();
    const { dataStore, view } = await seedAuthoringSample({ bytes: buildSampleBytes(parsedGuid) });
    view.setExpressIdWatermark(100);
    const overlayGuid = generateIfcGuid();
    const created = new StoreEditor(dataStore, view).addEntity('IfcWall', [
      overlayGuid, null, 'Overlay Wall', null, null, null, null, null, null,
    ]);
    assert.equal(created.expressId, 101);

    // Select and isolate the authored overlay wall #101, then capture a BCF viewpoint.
    useViewerStore.setState({
      selectedEntityId: 101,
      selectedEntityIds: new Set([101]),
      selectedEntity: { modelId: SAMPLE_MODEL, expressId: 101 },
      selectedEntitiesSet: new Set([`${SAMPLE_MODEL}:101`]),
      isolatedEntities: new Set([101]),
      hiddenEntities: new Set(),
      cameraCallbacks: { resolveHighlightIds: (ids: number[]) => ids },
    });

    const viewpoint = await captureNativeBcfViewpoint(renderer, null, {
      includeSnapshot: false,
      includeSelection: true,
      includeHidden: true,
    });
    assert.ok(viewpoint, 'viewpoint capture must succeed');
    assert.deepEqual(viewpoint.components?.selection?.map((c) => c.ifcGuid), [overlayGuid]);
    assert.deepEqual(viewpoint.components?.visibility?.exceptions?.map((c) => c.ifcGuid), [overlayGuid]);

    // Clear isolation and switch selection to parsed wall #1, then reapply viewpoint.
    useViewerStore.setState({
      selectedEntityId: 1,
      selectedEntityIds: new Set([1]),
      selectedEntity: { modelId: SAMPLE_MODEL, expressId: 1 },
      selectedEntitiesSet: new Set([`${SAMPLE_MODEL}:1`]),
      isolatedEntities: null,
      hiddenEntities: new Set(),
    });

    applyNativeBcfViewpoint(viewpoint, renderer, false);
    const afterApply = useViewerStore.getState();
    assert.equal(afterApply.selectedEntityId, 101, 'overlay entity #101 must be selected');
    assert.deepEqual(afterApply.selectedEntityIds, new Set([101]));
    assert.deepEqual(afterApply.selectedEntity, { modelId: SAMPLE_MODEL, expressId: 101 });
    assert.deepEqual(afterApply.isolatedEntities, new Set([101]), 'overlay entity #101 must be isolated');

    // Hide exception targeting the overlay entity must hide #101.
    const hideViewpoint = {
      guid: 'vp-hide-overlay',
      components: {
        visibility: { defaultVisibility: true, exceptions: [{ ifcGuid: overlayGuid }] },
      },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(hideViewpoint, renderer, false);
    assert.deepEqual(useViewerStore.getState().hiddenEntities, new Set([101]));

    // Header provenance and chart dataset element lookup also resolve overlay entities.
    useViewerStore.getState().clearEntitySelection();
    const headers = headerFilesForNativeViewpoints([hideViewpoint]);
    assert.equal(headers.length, 1);
    const topic = { guid: 't-overlay', viewpoints: [viewpoint] } as BCFTopic;
    assert.deepEqual(topicElementIds(topic, useViewerStore.getState()), [101]);
  });

  it('resolves renamed GlobalIds (named and positional) and rejects stale original GlobalIds', async () => {
    const oldGuid = generateIfcGuid();
    const renamedGuid = generateIfcGuid();
    const positionalGuid = generateIfcGuid();
    const { view } = await seedAuthoringSample({ bytes: buildSampleBytes(oldGuid) });
    useViewerStore.setState({ cameraCallbacks: { resolveHighlightIds: (ids: number[]) => ids } });

    view.setAttribute(1, 'GlobalId', renamedGuid, oldGuid);

    // Renamed GlobalId resolves to #1.
    const renamedVp = {
      guid: 'vp-renamed',
      components: { selection: [{ ifcGuid: renamedGuid }] },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(renamedVp, renderer, false);
    assert.equal(useViewerStore.getState().selectedEntityId, 1);

    // Stale pre-rename GlobalId must no longer resolve and must clear previous selection.
    const staleVp = {
      guid: 'vp-stale-old-guid',
      components: { selection: [{ ifcGuid: oldGuid }] },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(staleVp, renderer, false);
    assert.equal(useViewerStore.getState().selectedEntityId, null);
    assert.equal(useViewerStore.getState().selectedEntityIds.size, 0);

    // Positional attribute 0 edit overrides named/parsed GlobalId too.
    view.setPositionalAttribute(1, 0, positionalGuid);
    const posVp = {
      guid: 'vp-positional',
      components: { selection: [{ ifcGuid: positionalGuid }] },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(posVp, renderer, false);
    assert.equal(useViewerStore.getState().selectedEntityId, 1);
    assert.deepEqual(topicElementIds({ guid: 't-pos', viewpoints: [posVp] } as BCFTopic, useViewerStore.getState()), [1]);
    assert.deepEqual(topicElementIds({ guid: 't-stale', viewpoints: [renamedVp] } as BCFTopic, useViewerStore.getState()), []);
  });

  it('excludes deleted original entities (tombstones) and ignores non-IfcRoot overlay records', async () => {
    const parsedGuid = generateIfcGuid();
    const overlayGuid = generateIfcGuid();
    const nonRootToken = 'NON-ROOT-MAT-TOKEN-001';
    const { dataStore, view } = await seedAuthoringSample({ bytes: buildSampleBytes(parsedGuid) });
    view.setExpressIdWatermark(100);
    new StoreEditor(dataStore, view).addEntity('IfcWall', [
      overlayGuid, null, 'Survivor', null, null, null, null, null, null,
    ]);
    view.createEntity('IfcMaterial', [nonRootToken, null, null]);
    view.deleteEntity(1);

    useViewerStore.setState({
      selectedEntityId: 101,
      selectedEntityIds: new Set([101]),
      selectedEntity: { modelId: SAMPLE_MODEL, expressId: 101 },
      selectedEntitiesSet: new Set([`${SAMPLE_MODEL}:101`]),
      cameraCallbacks: { resolveHighlightIds: (ids: number[]) => ids },
    });

    // Deleted wall #1 must not resolve; selection must clear rather than staying on #101.
    const deletedVp = {
      guid: 'vp-deleted',
      components: { selection: [{ ifcGuid: parsedGuid }] },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(deletedVp, renderer, false);
    assert.equal(useViewerStore.getState().selectedEntityId, null);
    assert.deepEqual(topicElementIds({ guid: 't-del', viewpoints: [deletedVp] } as BCFTopic, useViewerStore.getState()), []);

    // Non-IfcRoot attribute 0 (IfcMaterial.Name) must never match as a GlobalId.
    const nonRootVp = {
      guid: 'vp-non-root',
      components: { selection: [{ ifcGuid: nonRootToken }] },
    } as BCFViewpoint;
    applyNativeBcfViewpoint(nonRootVp, renderer, false);
    assert.equal(useViewerStore.getState().selectedEntityId, null);
    assert.deepEqual(topicElementIds({ guid: 't-nonroot', viewpoints: [nonRootVp] } as BCFTopic, useViewerStore.getState()), []);
  });
});
