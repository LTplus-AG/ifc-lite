/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { parseIDS } from '@ifc-lite/ids';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { Rule, type RuleSetFile } from '@ifc-lite/rules';
import { scopedIdsAccessor } from '@/lib/ids/scoped-accessor';
import { createDataAccessor } from '@/hooks/ids/idsDataAccessor';
import { validateIdsReportBlock } from '@ifc-lite/sdk/review';
import { buildReportJSON, buildReportHTML } from '@/hooks/ids/idsExportService';
import { RefusalError } from '@/lib/refusal';
import { runIdsCheck } from './run-ids-check';
import { runInformationCheck } from './run-information-check';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#100=IFCWALL('0wall00000000000000000',$,'Wall A',$,$,$,$,$,.STANDARD.);
#101=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('NONE'),$);
#102=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_WallCommon',$,(#101));
#103=IFCRELDEFINESBYPROPERTIES('0rel000000000000000000',$,$,$,(#100),#102);
ENDSEC;
END-ISO-10303-21;`;
const document = parseIDS(`<ids xmlns="http://standards.buildingsmart.org/IDS">
<info><title>Automation check</title></info><specifications>
<specification name="Walls are F90" ifcVersion="IFC4">
<applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
<requirements><property dataType="IFCLABEL"><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
<baseName><simpleValue>FireRating</simpleValue></baseName><value><simpleValue>F90</simpleValue></value></property></requirements>
</specification></specifications></ids>`);
const models = new Map([['M', { name: 'walls.ifc', sourceFingerprint: 'source-identity' }]]);
const ruleSet: RuleSetFile = { version: 1, name: 'Fire rating', rules: [{
  id: 'fire-rating', name: 'Walls are F90',
  applicability: { groups: [{ rules: [Rule.ifcType(['IfcWall'])], combinator: 'AND' }], authoredAs: 'chips' },
  requirement: { kind: 'element', block: { groups: [{ rules: [Rule.property('Pset_WallCommon', 'FireRating', 'eq', 'F90')], combinator: 'AND' }], authoredAs: 'chips' } },
}] };
async function fixture() {
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer, { disableWorkerScan: true });
  const mutationView = new MutablePropertyView(null, 'M');
  mutationView.setExpressIdWatermark(103);
  return { dataStore, mutationView };
}
const originalWorker = globalThis.Worker;
afterEach(() => {
  if (originalWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker;
  else globalThis.Worker = originalWorker;
});

describe('shared native check execution (#6612)', () => {
  it('IDS evaluates effective corrections, deletions and creations, and snapshots remain independent', async () => {
    const { dataStore, mutationView } = await fixture();
    const input = { document, modelId: 'M', dataStore, mutationView, locale: 'en' as const, models };
    const before = await runIdsCheck(input);
    assert.equal(before.report.summary.totalEntitiesFailed, 1);
    mutationView.setProperty(100, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
    const corrected = await runIdsCheck(input);
    assert.equal(corrected.report.summary.totalEntitiesPassed, 1);
    mutationView.deleteEntity(100);
    const created = mutationView.createEntity('IfcWall', ['0created00000000000000', null, 'Authored wall']);
    mutationView.setProperty(created.expressId, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String, undefined, false, 'IFCLABEL');
    const authored = await runIdsCheck(input);
    assert.equal(authored.report.summary.totalEntitiesChecked, 1);
    assert.equal(authored.report.summary.totalEntitiesPassed, 1);
    assert.equal(authored.report.specificationResults[0].entityResults[0].expressId, created.expressId);
    assert.equal(before.snapshot.summary.failed, 1);
    assert.equal(corrected.snapshot.summary.failed, 0);
    assert.equal(corrected.snapshot.reportModels?.[0].name, 'walls.ifc');
  });

  it('information checks honor explicit federation scope and overlay membership', async () => {
    const { dataStore, mutationView } = await fixture();
    mutationView.deleteEntity(100);
    const created = mutationView.createEntity('IfcWall', ['0created00000000000000', null, 'Authored wall']);
    mutationView.setProperty(created.expressId, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String, undefined, false, 'IFCLABEL');
    const outcome = await runInformationCheck({ ruleSet, models: [{ id: 'M', store: dataStore, mutationView }], reportModels: models });
    assert.equal(outcome.report.summary.totalEntitiesChecked, 1);
    assert.equal(outcome.report.summary.totalEntitiesPassed, 1);
    assert.deepEqual(outcome.report.modelInfo.map((model) => model.modelId), ['M']);
    assert.equal(outcome.snapshot.reportModels?.[0].name, 'walls.ifc');
  });

  it('information requirements see corrected values without mutating the parsed source store', async () => {
    const { dataStore, mutationView } = await fixture();
    const input = { ruleSet, models: [{ id: 'M', store: dataStore, mutationView }], reportModels: models };
    const before = await runInformationCheck(input);
    assert.equal(before.report.summary.totalEntitiesFailed, 1);
    mutationView.setProperty(100, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
    const corrected = await runInformationCheck(input);
    assert.equal(corrected.report.summary.totalEntitiesPassed, 1);
    const sourceOnly = await runInformationCheck({ ...input, models: [{ id: 'M', store: dataStore }] });
    assert.equal(sourceOnly.report.summary.totalEntitiesFailed, 1, 'materialization must not rewrite the original store');
  });

  it('captures provenance before progress callbacks can rename the live model', async () => {
    const { dataStore } = await fixture();
    const model = { name: 'original.ifc', sourceFingerprint: 'original-source' };
    const outcome = await runIdsCheck({
      document, modelId: 'M', dataStore, locale: 'en', models: new Map([['M', model]]),
      onProgress: () => { model.name = 'replacement.ifc'; model.sourceFingerprint = 'replacement-source'; },
    });
    assert.equal(model.name, 'replacement.ifc', 'the live model must actually change');
    assert.equal(outcome.snapshot.reportModels?.[0].name, 'original.ifc');
  });

  it('aborting an active worker terminates it and never starts main-thread fallback', async () => {
    const { dataStore } = await fixture();
    const controller = new AbortController();
    let terminated = false;
    let progress = 0;
    class WaitingWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage() { queueMicrotask(() => controller.abort()); }
      terminate() { terminated = true; }
    }
    (globalThis as { Worker?: unknown }).Worker = WaitingWorker;
    await assert.rejects(runIdsCheck({ document, modelId: 'M', dataStore, locale: 'en', models, signal: controller.signal, onProgress: () => progress++ }), { name: 'AbortError' });
    assert.equal(terminated, true);
    assert.equal(progress, 0, 'fallback evaluation would emit progress');
  });

  it('cancellation during non-abortable IDS execution prevents a completed result', async () => {
    const { dataStore } = await fixture();
    const controller = new AbortController();
    await assert.rejects(runIdsCheck({ document, modelId: 'M', dataStore, locale: 'en', models, signal: controller.signal, onProgress: () => controller.abort() }), { name: 'AbortError' });
  });

  it('already cancelled information work refuses execution without progress', async () => {
    const { dataStore } = await fixture();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(runInformationCheck({ ruleSet, models: [{ id: 'M', store: dataStore }], reportModels: models, signal: controller.signal, onProgress: () => assert.fail('cancelled check emitted progress') }), { name: 'AbortError' });
  });
});

it('IDS scopes candidate scans while preserving referenced property definitions (#10371)', async () => {
  const { dataStore, mutationView } = await fixture();
  const input = { document, modelId: 'M', dataStore, mutationView, locale: 'en' as const, models };
  const scoped = scopedIdsAccessor(createDataAccessor(dataStore, 'M', mutationView), [100]);
  assert.equal(scoped.getPropertyValue(100, 'Pset_WallCommon', 'FireRating')?.value, 'NONE', 'referenced pset and property entities remain readable outside the subset');
  const empty = await runIdsCheck({ ...input, entityIds: [] });
  assert.equal(empty.report.summary.totalEntitiesChecked, 0, 'an empty subset never becomes the whole model');
  const selected = await runIdsCheck({ ...input, entityIds: [100] });
  assert.equal(selected.report.summary.totalEntitiesChecked, 1, 'the entity-facet type fast path respects the subset');
  assert.equal(selected.report.summary.totalEntitiesFailed, 1);
  assert.deepEqual(selected.report.targetScope, { kind: 'subset', entityCount: 1 });
  assert.deepEqual(selected.snapshot.targetScope, { kind: 'subset', entityCount: 1 });
  assert.deepEqual(buildReportJSON(selected.report).targetScope, { kind: 'subset', entityCount: 1 });
  assert.match(buildReportHTML(selected.report, 'en'), /Filtered population: 1 candidates/);
  const invalidScopeErrors: Parameters<typeof validateIdsReportBlock>[2] = [];
  validateIdsReportBlock({ ...selected.snapshot, targetScope: { kind: 'subset', entityCount: -1 } }, 'report', invalidScopeErrors);
  assert.ok(invalidScopeErrors.some(error => error.path === 'report.targetScope'), 'portable readers reject an invalid scope qualifier');
  selected.report.targetScope!.entityCount = 999;
  assert.equal(selected.snapshot.targetScope?.entityCount, 1, 'saved evidence does not share mutable scope metadata');
  mutationView.setProperty(100, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
  const corrected = await runIdsCheck({ ...input, entityIds: [100] });
  assert.equal(corrected.report.summary.totalEntitiesPassed, 1, 'property definitions outside the candidate set still resolve');
  const nonexistent = await runIdsCheck({ ...input, entityIds: [999999] });
  assert.equal(nonexistent.report.summary.totalEntitiesChecked, 0);
  const propOnlyDoc = parseIDS(`<ids xmlns="http://standards.buildingsmart.org/IDS">
<info><title>Property-only scoped check</title></info><specifications>
<specification name="FireRating present" ifcVersion="IFC4">
<applicability minOccurs="0" maxOccurs="unbounded"><property><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet><baseName><simpleValue>FireRating</simpleValue></baseName></property></applicability>
<requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
</specification></specifications></ids>`);
  const scopedPropOutside = await runIdsCheck({ ...input, document: propOnlyDoc, entityIds: [999999] });
  assert.equal(scopedPropOutside.report.summary.totalEntitiesChecked, 0, 'non-entity broadphase respects the candidate subset');
  const scopedPropInside = await runIdsCheck({ ...input, document: propOnlyDoc, entityIds: [100] });
  assert.equal(scopedPropInside.report.summary.totalEntitiesChecked, 1, 'non-entity broadphase includes entities inside the subset');
});

it('keeps missing STEP references visible in a scoped IDS run (#15686)', async () => {
  const bytes = new TextEncoder().encode(IFC.replace('(#101)', '(#994)'));
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const { report, snapshot } = await runIdsCheck({
    document, modelId: 'M', dataStore, locale: 'en', models, entityIds: [100],
  });
  const [gap] = report.specificationResults[0].notEvaluated ?? [];
  assert.equal(gap?.expressId, 100);
  assert.match(gap.reason, /#994/);
  assert.equal(snapshot.summary.failed, 0);
});

it('refuses unreadable STEP files with validation.modelInput and handles unread records gently', async () => {
  const unreadableBytes = new TextEncoder().encode(IFC.replace('DATA;', 'DATA;\n/*\0*/'));
  const unreadableStore = await new IfcParser().parseColumnar(unreadableBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const refusal = (error: unknown) => error instanceof RefusalError
    && error.refusal.message?.labelKey === 'captureValidationRefusal.validation.modelInput';
  await assert.rejects(runIdsCheck({ document, modelId: 'M', dataStore: unreadableStore, locale: 'en', models }), refusal);
  await assert.rejects(runInformationCheck({ ruleSet, models: [{ id: 'M', store: unreadableStore }], reportModels: models }), refusal);

  const unreadWallBytes = new TextEncoder().encode(
    IFC.replace('DATA;', "DATA;\n#999999999999=IFCWALL('0wall00000000000000009',$,'Oversized',$,$,$,$,$,$);"),
  );
  const unreadStore = await new IfcParser().parseColumnar(unreadWallBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const { mutationView } = await fixture();
  mutationView.setProperty(100, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
  const idsOut = await runIdsCheck({ document, modelId: 'M', dataStore: unreadStore, mutationView, locale: 'en', models });
  assert.equal(idsOut.report.summary.notEvaluatedSpecifications, 1);
  assert.ok(idsOut.report.specificationResults[0].notEvaluated?.length);

  const ruleOut = await runInformationCheck({ ruleSet, models: [{ id: 'M', store: unreadStore, mutationView }], reportModels: models });
  assert.equal(ruleOut.report.summary.notEvaluatedSpecifications, 1);
  assert.ok(ruleOut.report.specificationResults[0].notEvaluated?.length);

  // Mixed representation: scanWarnings-only original store + pending mutation preserves the warning-only evidence
  const warningOnlyStore = {
    ...(await fixture()).dataStore,
    unreadRecords: undefined,
    scanWarnings: ['scan: original scan warning from base store'],
  };
  const mixedOut = await runInformationCheck({
    ruleSet,
    models: [{ id: 'M', store: warningOnlyStore, mutationView }],
    reportModels: models,
  });
  assert.equal(mixedOut.report.summary.notEvaluatedSpecifications, 1);
  assert.ok(
    mixedOut.report.specificationResults[0].notEvaluated?.some((e) => e.reason.includes('original scan warning from base store')),
  );
});
