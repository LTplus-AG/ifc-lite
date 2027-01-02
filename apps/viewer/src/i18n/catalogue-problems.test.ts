/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkCatalogue, isCatalogueRecord } from './catalogue-problems';
import { flowReviewEn } from './catalogues/flow-review.en';
import { registerEnglish } from './registry';
import { messageParameters } from './__tests__/message-parameters';
import { lazyMessageParameters } from './lazy-catalogue-shape';
import { requiredModule } from './__tests__/required-module';

describe('checkCatalogue (#4785)', () => {
  it('accepts a partial catalogue that keeps every placeholder, in any word order', () => {
    const raw = {
      'mergeLayersBanner.reloadButton': 'Neu laden',
      'appearanceAssignmentList.assignmentAriaLabel': '{modelName}: Zuweisung {position} ({sourceName})',
      'appearanceAssignmentList.summaryProducts': { one: 'ein Objekt', other: '{count} Objekte' },
    };
    assert.deepEqual(checkCatalogue(raw), { catalogue: raw, problems: [] });
  });

  it('drops and reports unknown keys, placeholder mismatches and malformed messages', () => {
    const checked = checkCatalogue({
      'mergeLayersBanner.reloadButton': 'Neu laden',
      'ribbon.noSuchKey': 'x',
      'appearanceAssignmentList.assignmentAriaLabel': 'Zuweisung {index}: {sourceName}',
      'appearanceAssignmentList.summaryProducts': { one: '{count} Objekt' },
      'appearanceAssignmentList.summaryExcluded': { one: 1, other: '{count} ausgeschlossen' },
      'appearanceAssignmentList.heading': ['Zuweisungen'],
    });
    assert.deepEqual(checked.catalogue, { 'mergeLayersBanner.reloadButton': 'Neu laden' });
    assert.deepEqual(checked.problems, [
      'ribbon.noSuchKey: not an English catalogue key',
      'appearanceAssignmentList.assignmentAriaLabel: unknown placeholder {index}',
      'appearanceAssignmentList.assignmentAriaLabel: missing placeholder {position}',
      'appearanceAssignmentList.assignmentAriaLabel: missing placeholder {modelName}',
      'appearanceAssignmentList.summaryProducts: plural message has no "other" form',
      'appearanceAssignmentList.summaryExcluded: plural form "one" must be a string',
      'appearanceAssignmentList.heading: must be a string or a plural object',
    ]);
  });
});

describe('lazy English catalogues (#6923)', () => {
  it('accept a locale translation of a lazy key, and compare its placeholders once the catalogue registered', () => {
    assert.deepEqual(checkCatalogue({ 'flowReview.digest': 'Vorschlag' }).problems, ['flowReview.digest: missing placeholder {digest}']);
    assert.deepEqual(checkCatalogue({ 'flowReview.digestt': 'Vorschlag {digest}' }).problems, ['flowReview.digestt: not an English catalogue key']);
    assert.deepEqual(checkCatalogue({ 'flowReview.digest': 'Vorschlag {digest}' }).problems, []);
    registerEnglish(flowReviewEn);
    assert.deepEqual(checkCatalogue({ 'flowReview.digest': 'Vorschlag' }).problems, ['flowReview.digest: missing placeholder {digest}']);
    assert.deepEqual(checkCatalogue({ 'flowReview.digest': 'Vorschlag {digest}', 'flowReviewX.nope': 'x' }).problems,
      ['flowReviewX.nope: not an English catalogue key']);
  });
});

/**
 * Every contributed locale file must load as a catalogue with no problems.
 * With no locale contributed yet this loops over nothing; it exists so the
 * first translator's pull request fails here, not in a user's browser.
 */
describe('contributed locale files (#4785)', () => {
  // Lazy catalogues load with their feature in the viewer; register them all
  // so their keys are compared like eager ones (#6923).
  before(() => registerEnglish(flowReviewEn));
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'locales');
  const files = existsSync(dir)
    ? readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    : [];

  for (const file of files) {
    it(`locales/${file} is a valid catalogue`, async () => {
      const module: { default?: unknown } = await import(pathToFileURL(path.join(dir, file)).href);
      assert.ok(isCatalogueRecord(module.default), `locales/${file} must default-export a catalogue object`);
      assert.deepEqual(checkCatalogue(module.default).problems, []);
      assert.doesNotThrow(() => Intl.getCanonicalLocales(file.slice(0, -'.ts'.length)));
    });
  }
});


it('#7040 startup metadata matches every lazy Flow review key and placeholder', () => {
  for (const [key, value] of Object.entries(flowReviewEn)) {
    const forms = typeof value === 'string' ? [value] : Object.values(value);
    const parameters = [...new Set(forms.flatMap(form => [...form.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1])))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
});

it('#8042 startup metadata matches every lazy IFC federation-assumption key and placeholder', async () => {
  const { ifcFederationAssumptionsEn } = await import('./catalogues/ifc-federation-assumptions.en');
  for (const [key, value] of Object.entries(ifcFederationAssumptionsEn)) {
    const parameters = [...new Set([...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
});

it('#7040 startup metadata matches every lazy LandXML georeferencing-assumption key and placeholder', async () => {
  // Dynamic: the catalogue is new with this feature, so a revert fails this assertion, not the file's load.
  const { landXmlGeorefAssumptionsEn } = await import('./catalogues/landxml-georef-assumptions.en');
  for (const [key, value] of Object.entries(landXmlGeorefAssumptionsEn)) {
    const parameters = [...new Set([...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
});

it('#9668 startup metadata matches every lazy structural glyph key and placeholder', async () => {
  const { structuralGlyphsEn } = await import('./catalogues/structural-glyphs.en');
  for (const [key, value] of Object.entries(structuralGlyphsEn)) {
    const parameters = [...new Set([...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
});

it('#8310 startup metadata matches every lazy registry key and placeholder', async () => {
  const { registryEn } = await import('./catalogues/registry.en');
  for (const [key, value] of Object.entries(registryEn)) {
    const parameters = [...new Set([...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
});

it('#9523 startup metadata matches every lazy agent bridge key and placeholder', async () => {
  const { agentBridgeEn } = await import('./catalogues/agent-bridge.en');
  for (const [key, value] of Object.entries(agentBridgeEn)) {
    const parameters = [...new Set([...value.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
  assert.equal(lazyMessageParameters('agentBridge.notAKey'), null);
});

it('#13687 validates Render translations before the panel registers its English catalogue', async () => {
  const { renderPanelEn } = await import('./catalogues/render-panel.en');
  assert.deepEqual(checkCatalogue(renderPanelEn).problems, []);
  assert.equal(lazyMessageParameters('renderPanel.notAKey'), null);
});

it('#13352 validates AI Render keys and placeholders before the panel loads', async () => {
  const { ifcrenderEn } = await import('./catalogues/ifcrender.en');
  for (const [key, message] of Object.entries(ifcrenderEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(message), key);
  }
  assert.equal(lazyMessageParameters('ifcrender.notAKey'), null);
});

it('A2UI startup metadata matches every lazy a2ui key and placeholder', async () => {
  const { a2uiEn } = await import('./catalogues/a2ui.en');
  for (const [key, value] of Object.entries(a2uiEn)) {
    const text = typeof value === 'string' ? value : Object.values(value).join(' ');
    const parameters = [...new Set([...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(lazyMessageParameters(key), parameters, key);
  }
  assert.equal(lazyMessageParameters('a2ui.notAKey'), null);
});

it('#9352 attachment notices cover each shipped locale plural category', async () => {
  const { storeyManagerEn } = await import('./catalogues/storey-manager.en');
  const locales = [
    ['de', (await import('./locales/de/storey-manager')).storeyManagerDe],
    ['fr', (await import('./locales/fr/storey-manager')).storeyManagerFr],
    ['it', (await import('./locales/it/storey-manager')).storeyManagerIt],
    ['ru', (await import('./locales/ru/storey-manager')).storeyManagerRu],
  ] as const;
  const keys = [
    'storeyManager.notice.columnNotResized', 'storeyManager.notice.columnAttachmentUnresolved',
    'storeyManager.notice.beamNotResized', 'storeyManager.notice.beamAttachmentUnresolved',
    'storeyManager.notice.memberNotResized', 'storeyManager.notice.memberAttachmentUnresolved',
    'storeyManager.notice.curtainWallNotResized', 'storeyManager.notice.curtainWallAttachmentUnresolved',
    'storeyManager.notice.elementNotResized',
  ] as const;
  registerEnglish(storeyManagerEn);
  for (const [locale, catalogue] of locales) {
    for (const key of keys) {
      const forms = catalogue[key];
      for (const category of new Intl.PluralRules(locale).resolvedOptions().pluralCategories) {
        assert.ok(category in forms, `${locale} ${key}: missing ${category}`);
      }
      assert.deepEqual(checkCatalogue({ [key]: forms }).problems, []);
    }
  }
  const ru = locales[3][1];
  assert.match(ru['storeyManager.notice.columnNotResized'].many, /\{count\} колонн:/);
  assert.match(ru['storeyManager.notice.memberNotResized'].few, /\{count\} стержня:/);
});

it('shared common.* UI labels exist across all shipped locales without retired duplicates', async () => {
  const { en } = await import('./en');
  const locales = [
    ['en', en as Record<string, unknown>],
    ['de', (await import('./locales/de')).default as Record<string, unknown>],
    ['fr', (await import('./locales/fr')).default as Record<string, unknown>],
    ['it', (await import('./locales/it')).default as Record<string, unknown>],
    ['ru', (await import('./locales/ru')).default as Record<string, unknown>],
  ] as const;
  const requiredCommonKeys = [
    'common.add', 'common.all', 'common.apply', 'common.cancel', 'common.clear',
    'common.close', 'common.copy', 'common.delete', 'common.discard', 'common.done',
    'common.edit', 'common.error', 'common.hide', 'common.loading', 'common.model',
    'common.none', 'common.open', 'common.preview', 'common.remove', 'common.reset',
    'common.retry', 'common.run', 'common.save', 'common.settings', 'common.show',
    'common.undo', 'common.unknown',
  ] as const;
  for (const [locale, catalogue] of locales) {
    for (const key of requiredCommonKeys) {
      assert.equal(typeof catalogue[key], 'string', `${locale} missing ${key}`);
      assert.ok((catalogue[key] as string).length > 0, `${locale} empty ${key}`);
    }
  }
  const retiredDuplicates = [
    'geometryExport.kmz.cancelButton',
    'geometryExport.kmz.errorTitle',
    'geometryExport.glb.cancelButton',
    'lensPanel.editor.save',
    'lensPanel.editor.cancel',
  ] as const;
  for (const key of retiredDuplicates) {
    assert.equal(key in en, false, `retired duplicate key still present in en: ${key}`);
  }
});

it('startup metadata matches every lazy definition-editor key and placeholder (LTplus-AG/ifcx-param#34)', async () => {
  const { paramDefinitionEn } = await requiredModule(() => import('./catalogues/param-definition.en'), 'the definition-editor catalogue exists');
  for (const [key, value] of Object.entries(paramDefinitionEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches every lazy parameter panel key and placeholder (LTplus-AG/ifcx-param#95)', async () => {
  const { paramPanelEn } = await requiredModule(() => import('./catalogues/param-panel.en'), 'the parameter panel catalogue exists');
  for (const [key, value] of Object.entries(paramPanelEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches the lazy workflow, reading and panel texts and their placeholders (#14911)', async () => {
  const [{ workflowRefusalsEn }, { readingRefusalsEn }, { panelHintsEn }] = await requiredModule(() => Promise.all([
    import('./catalogues/workflow-refusals.en'), import('./catalogues/reading-refusals.en'), import('./catalogues/panel-hints.en'),
  ]), 'the texts have catalogues');
  for (const [key, value] of Object.entries({ ...workflowRefusalsEn, ...readingRefusalsEn, ...panelHintsEn })) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  for (const prefix of ['workflowRefusal', 'readingRefusal', 'panelHint']) assert.equal(lazyMessageParameters(`${prefix}.unknown`), null);
});

it('startup metadata matches every lazy text of opening files and its placeholders (#14777)', async () => {
  const { fileOpeningEn } = await requiredModule(() => import('./catalogues/file-opening.en'), 'the texts of opening files have a catalogue');
  for (const [key, value] of Object.entries(fileOpeningEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('fileOpening.unknown'), null);
});

it('startup metadata matches every lazy editing refusal and its placeholders (#14777)', async () => {
  const { editRefusalsEn } = await requiredModule(() => import('./catalogues/edit-refusals.en'), 'the editing refusals have a catalogue');
  for (const [key, value] of Object.entries(editRefusalsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches every lazy feature refusal and its placeholders (#14777)', async () => {
  const { featureRefusalsEn } = await requiredModule(() => import('./catalogues/feature-refusals.en'), 'the feature refusals have a catalogue');
  const { startupRefusalsEn } = await requiredModule(() => import('./catalogues/startup-refusals.en'), 'the startup refusals have a catalogue');
  for (const [key, value] of Object.entries({ ...featureRefusalsEn, ...startupRefusalsEn })) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches every lazy storage refusal and its placeholders (#14777)', async () => {
  const { storageRefusalsEn } = await requiredModule(() => import('./catalogues/storage-refusals.en'), 'the storage refusals have a catalogue');
  for (const [key, value] of Object.entries(storageRefusalsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches every lazy terrain, zone, compare and BCF refusal and its placeholders (#14777)', async () => {
  const { terrainRefusalsEn } = await requiredModule(() => import('./catalogues/terrain-refusals.en'), 'the terrain refusals have a catalogue');
  for (const [key, value] of Object.entries(terrainRefusalsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('terrainRefusal.unknown'), null);
});

it('startup metadata matches every lazy export warning and its placeholders (#14777)', async () => {
  const { exportWarningsEn } = await requiredModule(() => import('./catalogues/export-warnings.en'), 'the export warnings have a catalogue');
  for (const [key, value] of Object.entries(exportWarningsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('exportWarning.unknown'), null);
});

it('startup metadata matches every lazy capture and validation refusal and its placeholders (#14777)', async () => {
  const { captureValidationRefusalsEn } = await requiredModule(
    () => import('./catalogues/capture-validation-refusals.en'),
    'the capture and validation refusals have a catalogue',
  );
  for (const [key, value] of Object.entries(captureValidationRefusalsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('captureValidationRefusal.unknown'), null);
});

it('startup metadata matches every key and placeholder of the roads on the terrain (#14522)', async () => {
  const { siteRoadsEn } = await requiredModule(() => import('./catalogues/site-roads.en'), 'the catalogue of the roads on the terrain exists');
  for (const [key, value] of Object.entries(siteRoadsEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
});

it('startup metadata matches every key and placeholder of the site context issue remarks (#14522)', async () => {
  const { siteIssuesEn } = await requiredModule(() => import('./catalogues/site-issues.en'), 'the site context issue catalogue exists');
  for (const [key, value] of Object.entries(siteIssuesEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('siteContext.issue.unknown'), null);
});

it('startup metadata matches every lazy cost-estimate key and placeholder', async () => {
  const { costEstimateEn } = await requiredModule(() => import('./catalogues/cost-estimate.en'), 'the cost estimate catalogue exists');
  for (const [key, value] of Object.entries(costEstimateEn)) {
    assert.deepEqual(lazyMessageParameters(key), messageParameters(value), key);
  }
  assert.equal(lazyMessageParameters('costEstimate.unknown'), null);
});
