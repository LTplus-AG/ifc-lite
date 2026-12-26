/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EntityTableBuilder, PropertyTableBuilder, PropertyValueType, QuantityTableBuilder, RelationshipGraphBuilder, StringTable } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { buildIfcxDataStore, type IfcDataStore } from '@ifc-lite/parser';
import { buildChangedArtifacts, type BuildArtifactsDeps } from './changed-artifacts.js';
import { LEGACY_MODEL_ID, type ChangesExportState } from './model-changes.js';
import { exportModelIfcx } from './model-ifcx-export.js';
import { exportFailureMessage } from './step-records.js';
import * as stepRecordsReason from './step-records-reason.js';
import { registerLocale, resolve, resolveEnglish, setLocale } from '@/i18n/registry.js';
import { noticesEn } from '@/i18n/catalogues/notices.en.js';
import { noticesDe } from '@/i18n/locales/de/notices.js';
import { noticesFr } from '@/i18n/locales/fr/notices.js';
import { noticesIt } from '@/i18n/locales/it/notices.js';
import { noticesRu } from '@/i18n/locales/ru/notices.js';

const emptyIfcxBytes = (): ArrayBuffer => new TextEncoder().encode(JSON.stringify({
  header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '', author: '', timestamp: '' },
  imports: [],
  schemas: {},
  data: [],
})).buffer as ArrayBuffer;

function makeStore(enabledLayers?: Array<{ buffer: ArrayBuffer; name: string }>): IfcDataStore {
  const strings = new StringTable();
  const buf = emptyIfcxBytes();
  return buildIfcxDataStore({
    fileSize: buf.byteLength,
    parseTime: 0,
    strings,
    entities: new EntityTableBuilder(0, strings).build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: new RelationshipGraphBuilder().build(),
    ...(enabledLayers ? { layerStack: { getEnabledLayers: () => enabledLayers } } : {}),
  }, buf);
}

describe('viewer all-layers-disabled export refusal (#15115)', () => {
  it('detects only federated IFC5 stores with zero enabled layers', () => {
    const check = (stepRecordsReason as { hasAllFederatedLayersDisabled?: (store: { schemaVersion: 'IFC4' | 'IFC5'; sourceKind?: 'step' | 'tabular' }) => boolean })
      .hasAllFederatedLayersDisabled;
    assert.equal(typeof check, 'function', 'hasAllFederatedLayersDisabled must be exported');
    assert.equal(check!(Object.assign({ schemaVersion: 'IFC5' as const }, { _federatedBuffers: [] })), true);
    assert.equal(check!(Object.assign({ schemaVersion: 'IFC5' as const, sourceKind: 'step' as const }, { _federatedBuffers: [] })), false);
    assert.equal(check!({ schemaVersion: 'IFC5' as const }), false);
    assert.equal(
      check!(Object.assign({ schemaVersion: 'IFC5' as const }, { _federatedBuffers: [{ buffer: new ArrayBuffer(0), name: 'empty.ifcx' }] })),
      false,
    );
    assert.equal(check!(Object.assign({ schemaVersion: 'IFC4' as const }, { _federatedBuffers: [] })), false);
  });

  it('refuses viewer exportModelIfcx when all layers are off and nothing was created, but allows created entities and genuinely empty files', async () => {
    const allOff = makeStore([]);
    let caught: unknown;
    try {
      await exportModelIfcx({
        modelId: 'm1',
        dataStore: allOff,
        geometryResult: null,
        idOffset: 0,
        models: new Map(),
        options: { includeGeometry: false },
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, 'viewer exportModelIfcx must refuse when all federated layers are off');
    assert.equal(caught.name, 'AllLayersDisabledError');

    let caughtChangesOnly: unknown;
    try {
      await exportModelIfcx({
        modelId: 'm1',
        dataStore: allOff,
        geometryResult: null,
        idOffset: 0,
        models: new Map(),
        options: { includeGeometry: false, changesOnly: true },
      });
    } catch (error) {
      caughtChangesOnly = error;
    }
    assert.ok(caughtChangesOnly instanceof Error, 'viewer exportModelIfcx(changesOnly) must refuse when all federated layers are off');
    assert.equal(caughtChangesOnly.name, 'AllLayersDisabledError');

    // Creating one entity in the session allows export even with all source layers off.
    const view = new MutablePropertyView(allOff.properties ?? null, 'm1');
    const createdId = new StoreEditor(allOff, view).addEntity('IfcWall', ['0000000000000000000020', null, 'Wall 1', null, null, null, null, 'W-1']).expressId;
    const withCreated = await exportModelIfcx({
      modelId: 'm1',
      dataStore: allOff,
      geometryResult: null,
      mutationView: view,
      idOffset: 0,
      models: new Map(),
      options: { includeGeometry: false },
    });
    assert.ok(withCreated.stats.nodeCount > 0, 'session with created entity must export');

    // Deleting that created entity leaves nothing to write, so refusal returns.
    view.deleteEntity(createdId);
    let caughtAfterDelete: unknown;
    try {
      await exportModelIfcx({
        modelId: 'm1',
        dataStore: allOff,
        geometryResult: null,
        mutationView: view,
        idOffset: 0,
        models: new Map(),
        options: { includeGeometry: false },
      });
    } catch (error) {
      caughtAfterDelete = error;
    }
    assert.ok(caughtAfterDelete instanceof Error, 'viewer exportModelIfcx must refuse again after the created entity is deleted');
    assert.equal(caughtAfterDelete.name, 'AllLayersDisabledError');

    // Switching on an empty layer or opening a genuinely empty single-file IFCX still exports cleanly.
    const enabledEmpty = makeStore([{ buffer: emptyIfcxBytes(), name: 'empty.ifcx' }]);
    const fromEnabled = await exportModelIfcx({
      modelId: 'm1',
      dataStore: enabledEmpty,
      geometryResult: null,
      idOffset: 0,
      models: new Map(),
      options: { includeGeometry: false },
    });
    assert.equal(fromEnabled.stats.nodeCount, 0);

    const singleEmpty = makeStore();
    const fromSingle = await exportModelIfcx({
      modelId: 'm1',
      dataStore: singleEmpty,
      geometryResult: null,
      idOffset: 0,
      models: new Map(),
      options: { includeGeometry: false },
    });
    assert.equal(fromSingle.stats.nodeCount, 0);
  });

  it('translates AllLayersDisabledError in every viewer language', () => {
    const refusal = Object.assign(
      new Error('All layers are switched off. Switch on at least one layer to export.'),
      { name: 'AllLayersDisabledError' },
    );

    const catalogues = [
      ['en', noticesEn],
      ['de', noticesDe],
      ['fr', noticesFr],
      ['it', noticesIt],
      ['ru', noticesRu],
    ] as const;

    for (const [locale, cat] of catalogues) {
      const translated = exportFailureMessage(
        refusal,
        (key) => {
          assert.equal(key, 'notices.export.allLayersDisabled', `expected allLayersDisabled key for ${locale}`);
          const value = (cat as Record<string, unknown>)[key];
          assert.equal(typeof value, 'string', `missing translation for ${locale}`);
          return value as string;
        },
        'model.ifcx',
      );
      assert.ok(translated.length > 0, `empty translation for ${locale}`);
      if (locale !== 'en') {
        assert.notEqual(
          translated,
          (noticesEn as Record<string, unknown>)['notices.export.allLayersDisabled'],
          `${locale} must be translated`,
        );
      }
    }
  });

  it('reports both all-layers-disabled and left-out schedule refusals in localized UI text and English assistant text (#15115, #14804)', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    const allOff = makeStore([]);
    const view = new MutablePropertyView(allOff.properties ?? null, LEGACY_MODEL_ID);
    view.setProperty(1, 'Pset_WallCommon', 'Reference', 'W-1', PropertyValueType.String);
    const state: ChangesExportState = {
      models: new Map(),
      ifcDataStore: allOff,
      geometryResult: null,
      mutationViews: new Map([[LEGACY_MODEL_ID, view]]),
      georefMutations: new Map(),
      scheduleData: {
        hasSchedule: true,
        workCalendars: [],
        workSchedules: [],
        sequences: [],
        tasks: [{
          expressId: 0,
          globalId: 'gen-task-1',
          name: 'Pour slab',
          isMilestone: false,
          childGlobalIds: [],
          productExpressIds: [],
          productGlobalIds: [],
          controllingScheduleGlobalIds: [],
        }],
      },
      scheduleIsEdited: true,
      scheduleSourceModelId: LEGACY_MODEL_ID,
      collabRoomId: null,
      collabRoomModels: new Map(),
    };
    const deps: BuildArtifactsDeps = {
      resolveStepDataStore: async () => null,
      exportStep: async () => { throw new Error('unexpected STEP export'); },
      exportIfcx: async (modelId, dataStore, mutationView, invocation) => {
        const res = await exportModelIfcx({
          modelId,
          dataStore,
          geometryResult: invocation.geometryResult,
          mutationView,
          idOffset: invocation.idOffset,
          maxExpressId: invocation.maxExpressId,
          models: invocation.models,
          options: { includeGeometry: false, includeProperties: true, applyMutations: true },
        });
        return { content: res.content, ext: 'ifcx', mime: 'application/json', skippedCount: res.stats.skippedCount };
      },
    };

    try {
      setLocale('de');
      const germanAllOff = resolve('notices.export.allLayersDisabled');
      const germanSchedule = resolve('notices.export.scheduleNotInIfcx');
      const englishAllOff = resolveEnglish('notices.export.allLayersDisabled');
      const englishSchedule = resolveEnglish('notices.export.scheduleNotInIfcx');
      assert.notEqual(germanAllOff, englishAllOff, 'German all-layers-disabled text must differ from English');
      assert.notEqual(germanSchedule, englishSchedule, 'German schedule refusal text must differ from English');

      const result = await buildChangedArtifacts(state, deps);
      assert.equal(result.files.length, 0);
      assert.equal(result.skipped.length, 1);
      assert.equal(result.skipped[0].reason, `${germanAllOff} ${germanSchedule}`);
      assert.equal(result.skipped[0].english, `${englishAllOff} ${englishSchedule}`);
      assert.equal(result.scheduleRefused, germanSchedule);
      assert.equal(result.scheduleRefusedEnglish, englishSchedule);
    } finally {
      setLocale('en');
    }
  });
});
