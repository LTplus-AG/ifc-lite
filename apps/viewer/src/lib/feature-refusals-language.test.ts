/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why a zone file, a federation setup, a check file or a correction was refused reads
 * in the user's language, and scripts keep reading English (#14777). The locale
 * loads before the features, as in the viewer: a German text that startup does
 * not know would be dropped and show in English.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { createLocaleActivator } from '@/i18n/locale-activation';
import { englishMessage, setLocale } from '@/i18n/registry';

before(async () => {
  const activator = createLocaleActivator({ de: async () => (await import('@/i18n/locales/de')).default });
  assert.equal(await activator.activate(['de']), 'de');
  assert.equal(englishMessage('featureRefusal.notJson'), undefined, 'the language is loaded before the features');
});
afterEach(() => setLocale('en'));

it('#14777 a refused zone file says why in the chosen language', async () => {
  const { useViewerStore } = await import('@/store');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const outcome = useViewerStore.getState().importZoneSetsJSON('{"version": 99}');
  assert.ok(!outcome.ok);
  assert.equal(outcome.error, 'Unsupported zone-set file version 99 (expected 1).');
  assert.equal(shownRefusal(outcome), 'Version 99 der Zonensatz-Datei wird nicht unterstützt (erwartet: 1).');
  setLocale('en');
  assert.equal(shownRefusal(outcome), outcome.error);
});

it('#14777 a refused federation setup names the field in the chosen language', async () => {
  const { parseFederationSetupFile } = await import('@/lib/federation/federationSetupFile');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const outcome = parseFederationSetupFile(JSON.stringify({ formatVersion: 1, slots: [{ name: 'A', fileSize: 1, fingerprintHex: null, visible: 'yes' }] }));
  assert.ok(!outcome.ok);
  assert.equal(outcome.error, 'slots[0].visible must be a boolean.');
  assert.equal(shownRefusal(outcome), 'slots[0].visible muss true oder false sein.');
});

it('#14777 a comparison sidecar without its model says so in the chosen language', async () => {
  const { comparedModelIdentities } = await import('@/lib/compare/identitySidecar');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const outcome = await comparedModelIdentities({ baseModelId: 'gone', headModelId: 'gone' }, new Map());
  assert.ok('error' in outcome);
  assert.equal(outcome.error, 'Version A is no longer loaded.');
  assert.equal(shownRefusal(outcome), 'Version A ist nicht mehr geladen.');
});

it('#14777 a rule set, IDS or checklist file that cannot be read says why in the chosen language', async () => {
  const { importRuleSetFile } = await import('@/lib/validation/rule-set-io-browser');
  const { importIdsFileAsRuleSet } = await import('@/lib/validation/rule-set-ids-browser');
  const { parseChecklistText } = await import('@/lib/validation/manual/checklist');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const rules = await importRuleSetFile(new File(['{'], 'a.json'));
  assert.ok(!rules.ok);
  assert.match(rules.error, /^"a\.json" is not valid JSON: /);
  assert.match(shownRefusal(rules), /^„a\.json“ ist kein gültiges JSON: /);
  const ids = await importIdsFileAsRuleSet(new File(['<x/>'], 'b.ids'));
  assert.ok(!ids.ok);
  assert.match(ids.error, /^"b\.ids" is not a readable IDS file: /);
  assert.match(shownRefusal(ids), /^„b\.ids“ ist keine lesbare IDS-Datei: /);
  const list = parseChecklistText('{"version": 1, "name": "x", "groups": [{"id": ""}]}');
  assert.ok(!list.ok);
  assert.equal(list.error, 'groups[0].id must be a non-empty string');
  assert.equal(shownRefusal(list), 'groups[0].id muss ein nicht leerer Text sein');
});

it('#14777 a full check library says so in the chosen language, with its reason in English for scripts', async () => {
  const { checkDefinitionLibrary, emptyDefinitionLibrary, MAX_DEFINITIONS } = await import('@/lib/validation/definition-library-core');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const entry = { id: 'a', kind: 'rules' as const, file: { version: 1 as const, name: 'r', rules: [] } };
  const refused = checkDefinitionLibrary({ ...emptyDefinitionLibrary(), entries: Array.from({ length: MAX_DEFINITIONS + 1 }, () => entry) });
  assert.ok(refused);
  assert.equal(refused.reason, 'The definition library is full (100 checks). Export or delete a check first.');
  assert.equal(shownRefusal(refused), 'Die Prüfbibliothek ist voll (100 Prüfungen). Zuerst eine Prüfung exportieren oder löschen.');
});

it('#14777 a rejected correction value and an IDS error follow a language switch', async () => {
  const { parseCorrectionValue, CorrectionValueError } = await import('@/hooks/ids/idsCorrection');
  const { shownIdsError } = await import('@/hooks/ids/resolveValidationTarget');
  const { targetFilterRefusal } = await import('@/lib/ids/resolve-target-filter');
  const { shownRefusal } = await import('@/lib/refusal');
  const { resolve } = await import('@/i18n/registry');
  const { PropertyValueType } = await import('@ifc-lite/data');
  setLocale('de');
  assert.throws(() => parseCorrectionValue('abc', PropertyValueType.Real), (error: unknown) => {
    assert.ok(error instanceof CorrectionValueError);
    assert.equal(error.message, '"abc" is not a valid number');
    assert.equal(shownRefusal(error.refusal), '„abc“ ist keine gültige Zahl');
    return true;
  });
  const filter = targetFilterRefusal([]);
  assert.ok(filter);
  assert.equal(shownIdsError(filter, resolve), 'Für eine gefilterte IDS-Prüfung ist mindestens ein Objektfilter nötig.');
  setLocale('en');
  assert.equal(shownIdsError(filter, resolve), filter.reason);
});

it('#14777 a Gaussian capture that cannot be read says why in the chosen language, also from the worker', async () => {
  const { GAUSSIAN_FAILURE, GaussianFailure, gaussianFailureReply, gaussianReplyError } = await import('@/hooks/ingest/gaussianFailure');
  const { inspectGaussianAdmission } = await import('@/hooks/ingest/gaussianAdmission');
  const { captureFailureText, captureLoadFailure } = await import('@/hooks/ingest/gaussianRefusals');
  const { featureRefusal } = await import('@/lib/feature-refusals');
  const codes = Object.keys(GAUSSIAN_FAILURE) as (keyof typeof GAUSSIAN_FAILURE)[];
  assert.deepEqual(codes.map(code => featureRefusal(`gaussian.${code}`).reason), Object.values(GAUSSIAN_FAILURE));
  setLocale('de');
  const file = new File(['short'], 'a.splat');
  const refused = await inspectGaussianAdmission(file, await file.arrayBuffer());
  assert.ok(refused.kind === 'invalid');
  assert.equal(refused.reason, GAUSSIAN_FAILURE.splatSize);
  assert.equal(captureFailureText(refused.reason, refused.code), 'Die SPLAT-Datei ist leer oder abgeschnitten (nötig sind Einträge zu je 32 Byte).');
  const posted = gaussianReplyError(structuredClone(gaussianFailureReply(new GaussianFailure('compressed'))));
  assert.match(captureLoadFailure(posted), /: Komprimierte Gaussian-PLY-Dateien \(packed_position\) werden nicht unterstützt\.$/);
});

it('#14777 a Gaussian worker that crashes keeps the message it crashed with, and has a translated one when there is none', async (t) => {
  const { decodeGaussianInWorker } = await import('@/hooks/ingest/gaussianWorker');
  const { captureLoadFailure } = await import('@/hooks/ingest/gaussianRefusals');
  let message = '';
  class CrashingWorker {
    onerror: ((event: { message: string }) => void) | null = null;
    postMessage() { queueMicrotask(() => this.onerror?.({ message })); }
    terminate() {}
  }
  const original = globalThis.Worker;
  t.after(() => { globalThis.Worker = original; });
  globalThis.Worker = CrashingWorker as unknown as typeof Worker;
  const failure = () => decodeGaussianInWorker(new File(['x'], 'a.splat'), new AbortController().signal)
    .then(() => assert.fail('the worker crashed'), captureLoadFailure);
  setLocale('de');
  const unexplained = await failure();
  message = 'Eine Datei der App fehlt.';
  assert.ok((await failure()).endsWith(': Eine Datei der App fehlt.'), 'a missing file of the app is named (#14702)');
  assert.ok(!unexplained.includes('Gaussian decoder worker failed'), unexplained);
});

it('#14777 a quantity with its own unit, an IDS edit without a document and a waiting chart say so in the chosen language', async () => {
  const { quantityCell } = await import('@/lib/actions/table-cells');
  const { useViewerStore } = await import('@/store');
  const { prepareDocumentCharts } = await import('@/lib/document/prepare-charts');
  const { shownRefusal } = await import('@/lib/refusal');
  const { QuantityType } = await import('@ifc-lite/data');
  setLocale('de');
  const cell = quantityCell({} as never, 1, { name: 'Length', type: QuantityType.Length, value: 1, unit: 'FOOT' } as never, '2', 'm');
  assert.ok(!cell.ok);
  assert.equal(cell.detail, 'the quantity declares its own unit FOOT');
  assert.equal(shownRefusal({ reason: cell.detail, message: cell.message }), 'die Menge hat eine eigene Einheit: FOOT');

  const edit = useViewerStore.getState().idsStudioDispatch([]);
  assert.ok(!edit.ok);
  assert.equal(edit.issues[0].message, 'No IDS document is open.');
  assert.equal(shownRefusal(edit.issues[0].refusal!), 'Es ist kein IDS-Dokument geöffnet.');

  const chart = { id: 'c', source: 'elements', type: 'bar', title: 'C', dimension: 'type', measure: { agg: 'count' }, filter: { selector: 'IfcWall' } };
  const rows = { source: 'elements', columns: [{ id: 'type', label: 'Type', type: 'string' }], rows: [] };
  const { chartMessages } = prepareDocumentCharts({ blocks: [{ kind: 'chart', id: 'b', chart }] } as never, { elements: rows } as never, new Map());
  assert.equal(chartMessages.get('b'), 'Filter wird ausgewertet …');
});

it('#14777 a document exported by a workflow or a script keeps the English reason, the panel shows the chosen language', async () => {
  const { useViewerStore } = await import('@/store');
  const { prepareDocument } = await import('@/lib/document/prepare-document');
  const { prepareDocumentCharts } = await import('@/lib/document/prepare-charts');
  const { chartElementFilterKey, readChartFilter } = await import('@/lib/charts/source-filter');
  const { ELEMENT_COLUMNS, elementsDataset } = await import('@ifc-lite/charts');
  setLocale('de');
  const filter = { selector: 'material=NULL' };
  const chart = { id: 'c', source: 'elements', type: 'bar', title: 'C', dimension: ELEMENT_COLUMNS.ifcType, measure: { agg: 'count' }, filter };
  const document = { version: 1, id: 'd', name: 'D', page: { size: 'A4', orientation: 'portrait' }, blocks: [{ kind: 'chart', id: 'b', chart }] } as never;
  const reading = readChartFilter(filter.selector);
  assert.ok(!reading.ok);
  const exported = await prepareDocument(document, { ...useViewerStore.getState(), models: new Map(), activeModelId: null });
  assert.equal(exported.chartMessages.get('b'), reading.refusal.reason);
  assert.match(reading.refusal.reason, /^Nothing in this selector maps to a filter rule: /);
  const panel = prepareDocumentCharts(document, { elements: elementsDataset([]) } as never, new Map([[chartElementFilterKey(filter)!, { status: 'error' as const, refusal: reading.refusal }]]));
  assert.match(panel.chartMessages.get('b')!, /^Kein Teil dieses Selektors entspricht einer Filterregel: /);
});

it('#14777 a selector with thousands of unusable parts names the first ones and counts the rest', async () => {
  const { readChartFilter } = await import('@/lib/charts/source-filter');
  const { shownRefusal } = await import('@/lib/refusal');
  const read = (terms: number) => {
    const reading = readChartFilter(Array.from({ length: terms }, () => 'material=NULL').join(', '));
    assert.ok(!reading.ok);
    return reading.refusal;
  };
  setLocale('de');
  const long = read(5000);
  const shown = shownRefusal(long);
  assert.equal(shown.split('material=NULL').length - 1, 20);
  assert.ok(shown.endsWith('; und 4980 weitere.'), shown.slice(-80));
  assert.equal(long.reason.split('material=NULL').length - 1, 5000, 'scripts get every reason');
  assert.equal(shownRefusal(read(21)).split('material=NULL').length - 1, 21, 'a single one more is named');
});

it('#14777 a map address and a site context issue are worded in the chosen language, the stored message stays English', async () => {
  const { validateCustomBasemap, BROWSER_ACCESS_BLOCKED } = await import('@/lib/geo/custom-basemap');
  const { validateTilesetUrl } = await import('@/lib/geo/custom-3dtiles');
  const { shownIssue, viewerIssue } = await import('@/lib/site-context/shown-issue');
  const { featureRefusal } = await import('@/lib/feature-refusals');
  const { shownRefusal } = await import('@/lib/refusal');
  const { resolve } = await import('@/i18n/registry');
  setLocale('de');
  const map = validateCustomBasemap({ protocol: 'xyz', url: 'https://{s}.example.org/{z}/{x}/{y}.png', credit: 'x' });
  assert.ok(!map.ok);
  assert.match(map.refusal.reason, /^"\{s\}" is not a tile placeholder this viewer substitutes\. Supported: \{z\}, \{x\}, \{y\}/);
  assert.match(shownRefusal(map.refusal), /^„\{s\}“ ist kein Platzhalter, den dieser Viewer ersetzt\. Möglich sind: \{z\}, \{x\}, \{y\}/);
  assert.match(shownRefusal(BROWSER_ACCESS_BLOCKED), /^Dieser Server erlaubt keinen Zugriff aus dem Browser/);
  const tiles = validateTilesetUrl('ftp://example.org');
  assert.ok(!tiles.ok);
  assert.match(shownRefusal(tiles.refusal), /^Der Browser lädt die Kacheln direkt\./);
  const raised = viewerIssue('site-context-fallback', 'warning', { reason: 'HTTP 503' }, featureRefusal('site.sourceFailed'));
  assert.equal(raised.message, 'HTTP 503 The source could not be loaded at this location.');
  assert.equal(shownIssue(raised, resolve), 'HTTP 503 Die Quelle konnte für diesen Ort nicht geladen werden.');
  const stored = { code: 'footprint-preview-unplaced', severity: 'warning' as const, message: '2 footprints lacked a sample.', count: 2 };
  assert.match(shownIssue(stored, resolve), /^2 Gebäudeumrisse fehlen in der 3D-Vorschau/);
  assert.equal(shownIssue({ code: 'other', severity: 'info', message: 'As written.' }, resolve), 'As written.');
  const gaps = 'The lidar surface has gaps here, so more building heights are estimated: TQ38se_FZ_DSM_1m: HTTP 404';
  assert.equal(shownIssue({ code: 'building-heights-surface-gaps', severity: 'warning', message: gaps }, resolve),
    'Das Lidar-Oberflächenmodell hat hier Lücken, darum sind mehr Gebäudehöhen geschätzt: TQ38se_FZ_DSM_1m: HTTP 404', 'the cause is kept');
  setLocale('en');
  assert.equal(shownIssue(stored, resolve), stored.message);
});

it('#14777 a schedule import reports its summary, warnings and refusals in the chosen language, its data stays English', async () => {
  const { importScheduleFromText } = await import('@/components/viewer/schedule/import');
  const { describeImportOutcome } = await import('@/components/viewer/schedule/useScheduleFileImport');
  const { refusalFrom, shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const result = importScheduleFromText('plan.csv', 'Name,Start\nAushub,irgendwann');
  assert.deepEqual(result.warnings.map(warning => warning.reason), ['Could not read start date "irgendwann".']);
  assert.equal(describeImportOutcome(result, 'plan.csv').message,
    'Aus „plan.csv“ importiert: 1 Aufgabe, 0 Abhängigkeiten. Die Aufgaben sind noch nicht mit IFC-Bauteilen verknüpft. '
    + 'Das geht von Hand oder mit einem Skript. 1 Warnung: Das Startdatum „irgendwann“ ist nicht lesbar.');
  assert.throws(() => importScheduleFromText('plan.csv', 'Name'), (error: unknown) => {
    assert.match((error as Error).message, /^The CSV has no data rows/);
    assert.match(shownRefusal(refusalFrom(error)), /^Die CSV-Datei enthält keine Datenzeilen\./);
    return true;
  });
});

it('#14777 a CSV or lens file that cannot be read says so in the chosen language', async () => {
  const { parseCsvDraft } = await import('@/components/viewer/data-connector-helpers');
  const { importLensFile } = await import('@/components/viewer/lens-import');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const csv = parseCsvDraft('a,b\n"offen,1');
  assert.ok(!csv.ok);
  assert.equal(csv.refusal.reason, 'Failed to parse CSV: Unclosed CSV quote');
  assert.equal(shownRefusal(csv.refusal), 'Die CSV-Datei ist nicht lesbar: Ein Anführungszeichen wird nicht geschlossen.');
  const lens = await importLensFile(new File(['{'], 'lenses.json'), () => ({ ok: true }));
  assert.ok(!lens.ok);
  assert.equal(shownRefusal(lens.refusal), 'Die Datei enthält keine lesbaren Einfärbungen.');
  const { saveFailureOf } = await import('@/lib/storage/save-result');
  const unsaved = await importLensFile(new File(['[]'], 'lenses.json'), () => saveFailureOf('quota', 'notices.save.full', 'lenses'));
  assert.ok(!unsaved.ok);
  assert.match(unsaved.refusal.reason, /changes to colorings/);
  assert.notEqual(shownRefusal(unsaved.refusal), unsaved.refusal.reason, 'a file the browser could not store says so in the language too');
});

it('#14777 a stored BCF queue entry follows the language, the record keeps English and the server keeps its words', async () => {
  const { failureRefusal, noteRefusal, ownFailure, checkNote } = await import('@/lib/bcf-publication/outbox-text');
  const { decodeEntry } = await import('@/lib/bcf-publication/outbox-codec');
  const { shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const at = '2026-01-01T00:00:00.000Z';
  const fields = { title: 'Wand', labels: [], priority: null };
  const stored = { id: 'e', operation: 'updateTopic', topicGuid: 't', payload: {}, digest: 'd', state: 'failed', attempts: 1, queuedAt: at,
    failure: ownFailure(at, { code: 'permission', cause: 'action-denied', subject: 'update' }),
    check: { at, result: 'ambiguous', candidates: [{ guid: 'g', fields }], note: checkNote('topic-differs', fields).reason, noteCode: 'topic-differs' } };
  const entry = decodeEntry(JSON.parse(JSON.stringify(stored)));
  assert.ok(entry?.failure && entry.check);
  assert.equal(entry.failure.message, 'The server does not allow update on this issue.');
  assert.equal(shownRefusal(failureRefusal(entry.failure)), 'Der Server erlaubt die Aktion „update“ bei diesem Issue nicht.');
  assert.equal(entry.check.note, 'The server issue differs from both the update and its baseline: {"title":"Wand"}');
  assert.match(shownRefusal(noteRefusal(entry.check)!), /^Das Issue auf dem Server weicht .* ab: \{"title":"Wand"\}$/);
  assert.equal(shownRefusal(failureRefusal({ code: 'permission', message: 'Forbidden by policy 7' })), 'Forbidden by policy 7');
  assert.equal(shownRefusal(failureRefusal({ code: 'interrupted', message: 'any older wording' })),
    'Die Seite wurde während des Sendens geschlossen oder neu geladen.');
  const newer = decodeEntry({ ...JSON.parse(JSON.stringify(stored)), failure: { code: 'rejected', cause: 'from-the-future', message: 'As written.', at } });
  assert.equal(shownRefusal(failureRefusal(newer!.failure!)), 'As written.');
});

it('#14777 a comparison setup is refused in the chosen language, its error stays English for scripts', async () => {
  const { readComparisonRecipe } = await import('@/lib/compare/comparison-recipe-io');
  const { refusalFrom, shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  assert.throws(() => readComparisonRecipe('{'), (error: unknown) => {
    assert.equal((error as Error).message, 'Comparison recipe is not valid JSON.');
    assert.equal(shownRefusal(refusalFrom(error)), 'Die Vergleichskonfiguration enthält kein gültiges JSON.');
    return true;
  });
});

it('#14777 a chart filter, an extension and an error report give their reason in the chosen language', async () => {
  const { readChartFilter } = await import('@/lib/charts/source-filter');
  const { describeRunCommandError } = await import('@/services/extensions/runtime-errors');
  const { ExtensionInstallError, issueRefusal } = await import('@/services/extensions/host-installer');
  const { ReportClient } = await import('@/services/error-reports/client');
  const { featureRefusal } = await import('@/lib/feature-refusals');
  const { refusalFrom, shownRefusal } = await import('@/lib/refusal');
  setLocale('de');
  const reading = readChartFilter('IfcNoSuchClass');
  assert.ok(!reading.ok);
  assert.match(reading.refusal.reason, /^Nothing in this selector maps to a filter rule: /);
  assert.match(shownRefusal(reading.refusal), /^Kein Teil dieses Selektors entspricht einer Filterregel: /);
  assert.equal(describeRunCommandError('a.b', new Error('boom')), '„a.b“ ist fehlgeschlagen: boom');
  const own = featureRefusal('extension.grant', { capability: 'net' });
  const install = new ExtensionInstallError(featureRefusal('extension.loader'), [{ path: '', code: 'invalid_capability', message: own.reason, refusal: own } as never]);
  assert.equal(install.message, 'Loader rejected the new bundle');
  assert.equal(shownRefusal(install.refusal), 'Das Paket hat die Berechtigung „net“ nicht angefordert.');
  assert.deepEqual(issueRefusal({ path: '', code: 'invalid_format', message: 'From the package' }), { reason: 'From the package' });
  const client = new ReportClient(async () => new Response('', { status: 503 }));
  await assert.rejects(client.request('/x'), (error: unknown) => {
    assert.equal((error as Error).message, 'Reporting request failed (503)');
    assert.equal(shownRefusal(refusalFrom(error)), 'Die Anfrage an den Meldedienst ist fehlgeschlagen (503).');
    return true;
  });
});

it('#14777 a missing file of the app and a layer that did not load are worded when they are shown (#14702)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const { missingFileRefusal } = await import('@/lib/missing-file');
  const { featureRefusal } = await import('@/lib/feature-refusals');
  const { refusal, shownRefusal } = await import('@/lib/refusal');
  const { resolve } = await import('@/i18n/registry');
  const missing = missingFileRefusal(new TypeError('Failed to fetch dynamically imported module: /assets/a.js'));
  assert.ok(missing);
  assert.equal(missingFileRefusal(new Error('something else')), null);
  const layer = featureRefusal('site.categoryKeptWhy', { category: refusal('siteContext.category.terrain'), reason: missing });
  const english = resolve('viewerShell.missingFile.message');
  assert.equal(missing.reason, english);
  assert.ok(layer.reason.endsWith(`the previous one is still shown: ${english}`), layer.reason);
  setLocale('de');
  const german = resolve('viewerShell.missingFile.message');
  assert.notEqual(german, english);
  assert.equal(shownRefusal(missing), german);
  assert.ok(shownRefusal(layer).endsWith(`der bisherige wird weiter angezeigt: ${german}`), shownRefusal(layer));
});
