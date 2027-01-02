/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Warnings of an export follow the viewer language while scripts still read English (#14777). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { act } from 'react';
import { MergedExporter, StepExporter, type MergeModelInput, type StepExportOptions } from '@ifc-lite/export';
import { ExportWarningDetails } from '@/components/viewer/ExportWarningDetails.js';
import { resolveStepExportSource } from '@/components/viewer/step-export-source.js';
import { registerLocale, resolve, setLocale } from '@/i18n/registry.js';
import { parseStep } from '@/test/agent-tools-fixture';
import { cleanup, render } from '@/test/render.js';
import { refusalFrom, shownRefusal } from '../refusal.js';
import { exportChangedModelToStep } from './changed-model-export.js';
import { exportWarnings } from './export-warnings.js';
import { exportModelStep } from './model-step-export.js';
import { sectionMergeInputs } from './section-export.js';
import { englishWarning, shownWarning } from './shown-warning.js';

const TAGS = ['de', 'fr', 'it', 'ru'] as const;
before(async () => { for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default); });
afterEach(() => { cleanup(); act(() => setLocale('en')); });

const store = (prefix = '$', records = '', units = '') => parseStep(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectM000000000000m',$,'M',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#9=IFCUNITASSIGNMENT((#2${units}));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
${records}
ENDSEC;
END-ISO-10303-21;
`));
type Georef = NonNullable<StepExportOptions['georefMutations']>;
const UNSUPPORTED: Georef = { projectedCRS: { name: 'EPSG:2056', mapUnit: 'VENDOR UNIT' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } };
const NO_POSITION: Georef = { projectedCRS: { name: 'EPSG:2056' } };
const UNSUPPORTED_EN = 'Cannot express map unit "VENDOR UNIT" as an IfcNamedUnit: only metres (with any SI prefix), INCH, FOOT, YARD, MILE, US SURVEY FOOT and the survey units EPSG names (such as CLARKE\'S LINK) are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.';
/** What the dialog shows: the result for the model first (#16106). The exporter's own English line stays as it is. */
const UNSUPPORTED_SHOWN = 'The model may be in the wrong place on the map: the map unit "VENDOR UNIT" cannot be written as an IfcNamedUnit, so the file does not say which unit its map coordinates are in. Only metres (with any SI prefix), INCH, FOOT, YARD, MILE, US SURVEY FOOT and the survey units EPSG names (such as CLARKE\'S LINK) are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.';
const UNSUPPORTED_DE = 'Das Modell liegt auf der Karte möglicherweise am falschen Ort: Die Karteneinheit „VENDOR UNIT“ lässt sich nicht als IfcNamedUnit schreiben. In der Datei steht deshalb nicht, in welcher Einheit die Kartenkoordinaten sind. Unterstützt werden nur Meter (mit jedem SI-Präfix), INCH, FOOT, YARD, MILE, US SURVEY FOOT sowie die von EPSG benannten Vermessungseinheiten (z. B. CLARKE\'S LINK). IfcProjectedCRS.MapUnit blieb leer, statt fälschlich Meter anzugeben.';
const none = { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };

const exportStep = async (georefMutations: Georef) => exportModelStep({
  modelId: 'm', dataStore: await store(), scheduleState: null, options: { schema: 'IFC4', applyMutations: true, georefMutations },
});

test('#14777 a listed warning of an export follows the language, its English stays', async () => {
  const { stats, shownWarnings } = await exportStep(UNSUPPORTED);
  assert.deepEqual(stats.warnings, [UNSUPPORTED_EN]);
  assert.deepEqual(shownWarnings.map(englishWarning), [UNSUPPORTED_EN]);
  const root = render(<ExportWarningDetails warnings={[...shownWarnings, 'Another line of the exporter.']} open />);
  const lines = () => [...root.querySelectorAll('li')].map((line) => line.textContent);
  assert.deepEqual(lines(), [UNSUPPORTED_SHOWN, 'Another line of the exporter.']);
  act(() => setLocale('de'));
  assert.deepEqual(lines(), [UNSUPPORTED_DE, 'Another line of the exporter.']);
  for (const tag of ['fr', 'it', 'ru']) {
    act(() => setLocale(tag));
    assert.notEqual(lines()[0], UNSUPPORTED_SHOWN, tag);
    assert.match(lines()[0] ?? '', /VENDOR UNIT.*IfcNamedUnit.*MapUnit/, tag);
  }
});

test('#14777 a refused export of georeferencing edits says why in the language of the user', async () => {
  const english = 'Georeferencing was not exported: no position was given for the new IfcProjectedCRS.';
  const german = 'Die Georeferenzierung wurde nicht exportiert: Für das neue IfcProjectedCRS wurde keine Position angegeben.';
  const dataStore = await store();
  setLocale('de');
  for (const attempt of [
    () => exportStep(NO_POSITION),
    () => exportChangedModelToStep('m', dataStore, undefined, { schema: 'IFC4', georefMutations: NO_POSITION, scheduleState: null, description: '' }),
  ]) {
    const error = await attempt().then(() => null, (reason: unknown) => reason);
    assert.equal((error as Error).message, english);
    assert.equal(shownRefusal(refusalFrom(error)), german);
  }
  // A line that names georeferencing itself is not introduced a second time.
  const ifc2x3 = await exportChangedModelToStep('m', dataStore, undefined, { schema: 'IFC2X3', georefMutations: NO_POSITION, scheduleState: null, description: '' })
    .then(() => null, (reason: unknown) => reason);
  assert.equal(shownRefusal(refusalFrom(ifc2x3)),
    'Georeferenzierung lässt sich erst ab IFC4 anlegen und bearbeiten. IFC2X3 unterstützt weder IfcProjectedCRS noch IfcMapConversion.');
});

test('#14777 a merge names the model in front of the translated warning, cropped or not', async () => {
  const inputs: MergeModelInput[] = [
    { id: 'a', name: 'Nord: Haus', dataStore: await store(), georefMutations: UNSUPPORTED },
    { id: 'b', name: 'Süd', dataStore: await store(), georefMutations: NO_POSITION },
  ];
  const german = [`Nord: Haus: ${UNSUPPORTED_DE}`,
    'Süd: Die Änderungen an der Georeferenzierung wurden nicht geschrieben. Für das neue IfcProjectedCRS wurde keine Position angegeben.'];
  setLocale('de');
  const merged = await new MergedExporter(inputs).exportAsync({ schema: 'IFC4' });
  const cropped = await sectionMergeInputs(inputs, none, 'IFC4', () => ({ planes: [] }));
  for (const shown of [exportWarnings(merged.stats), cropped.shownWarnings]) {
    assert.deepEqual(shown.map((warning) => shownWarning(warning)).filter((line) => german.includes(line)), german);
  }
  assert.ok(cropped.warnings.includes(`Nord: Haus: ${UNSUPPORTED_EN}`), 'scripts read English');
});

test('#14777 a merge into one length unit names the model and every sentence in the language', async () => {
  const inputs: MergeModelInput[] = [
    { id: 'a', name: 'Haupt', dataStore: await store() },
    { id: 'b', name: 'Nord', dataStore: await store('.MILLI.', "#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#2);\n#41=IFCMAPCONVERSION(#14,#40,1.,2.,3.,1.,0.,0.001);") },
  ];
  const { stats } = await new MergedExporter(inputs).exportAsync({ schema: 'IFC4', unitReconciliation: 'normalize' });
  const shown = exportWarnings(stats);
  assert.deepEqual(shown.map(englishWarning), stats.warnings);
  setLocale('de');
  const line = shown.map((warning) => shownWarning(warning)).find((text) => text.includes('Nord')) ?? '';
  assert.match(line, /^Das Modell „Nord“ ist georeferenziert\. .* Der Viewer kann Kartenumrechnungen aus „Nord“ .* versteht: #41\.$/);
  for (const tag of ['fr', 'it', 'ru']) {
    setLocale(tag);
    const text = shown.map((warning) => shownWarning(warning)).find((each) => each.includes('#41')) ?? '';
    assert.doesNotMatch(text, /carries georeferencing|cannot show|exportWarning/, tag);
    assert.match(text, /Nord.*Nord.*#41\.$/, tag);
  }
});

test('#14777 a merge of models with different units says so in the language of the user', async () => {
  const mass = (prefix: string) => `#3=IFCSIUNIT(*,.MASSUNIT.,${prefix},.GRAM.);`;
  const angle = "#4=IFCCONVERSIONBASEDUNIT(#5,.PLANEANGLEUNIT.,'DEGREE',#6);\n#5=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#6=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#7);"
    + "\n#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#50=IFCPROPERTYSINGLEVALUE('Slope',$,IFCPLANEANGLEMEASURE(30.),$);";
  const first: MergeModelInput = { id: 'a', name: 'A', dataStore: await store('$', mass('.KILO.'), ',#3') };
  const other = async (id: string, prefix: string, records: string, units: string): Promise<MergeModelInput> => ({ id, name: id, dataStore: await store(prefix, records, units) });
  const lines = async (inputs: MergeModelInput[], unitReconciliation: 'auto' | 'normalize') => {
    const { stats } = await new MergedExporter(inputs).exportAsync({ schema: 'IFC4', unitReconciliation });
    const shown = exportWarnings(stats);
    assert.deepEqual(shown.map(englishWarning), stats.warnings, 'scripts read English');
    return () => shown.map((warning) => shownWarning(warning));
  };
  const grams = await lines([first, await other('b', '.MILLI.', mass('$'), ',#3')], 'normalize');
  const millimetres = await lines([first, await other('b', '.MILLI.', mass('.KILO.'), ',#3')], 'auto');
  const degrees = await lines([first, await other('b', '.MILLI.', mass('.KILO.'), ',#3'), await other('c', '$', `${mass('.KILO.')}\n${angle}`, ',#3,#4')], 'auto');

  setLocale('de');
  assert.deepEqual(grams(), ['Werte können falsch sein: 1 Modell wurde in das Projekt des ersten Modells übernommen, obwohl sich diese Einheiten unterscheiden: MASSUNIT. Beim Zusammenführen werden sie nicht umgerechnet. Die Werte werden jetzt in den Einheiten des ersten Modells gelesen.']);
  assert.match(millimetres().join(' | '), /^1 Modell hat andere Einheiten als das erste Modell \(Länge\) und .* deshalb 2 Instanzen von IfcProject[^|]*$/);
  assert.match(degrees().join(' | '), /^2 Modelle haben andere Einheiten als das erste Modell \(Länge, ebener Winkel\) und .* deshalb 3 Instanzen von IfcProject[^|]*$/);

  for (const tag of ['en', ...TAGS]) {
    setLocale(tag);
    const all = [...grams(), ...millimetres(), ...degrees()];
    assert.equal(all.length, 3, tag);
    assert.doesNotMatch(all.join(' '), /unitReconciliation|model\(s\)|exportWarning|[{}]/, tag);
    if (tag !== 'en') assert.doesNotMatch(all.join(' '), /plane angle|length|the first model/, tag);
    // The advice names the choices as the export dialog does.
    for (const choice of ['exportDialog.mixedUnitsLabel', 'exportDialog.unitReconciliation.normalize', 'exportDialog.unitReconciliation.assumeShared'] as const) {
      assert.ok(all[1].includes(resolve(choice)), `${tag}: ${choice}`);
    }
    assert.ok(all[2].includes(resolve('exportDialog.unitReconciliation.normalize')), tag);
  }
});

test('#14777 an export through STEP bytes says in the language what happened to the georeferencing edits', async () => {
  const dataStore = await store();
  const model = { id: 'm', name: 'm', sourceFile: new File([], 'm.ifc'), ifcDataStore: dataStore, schemaVersion: 'IFC4' as const };
  const left = 'Die Änderungen an der Georeferenzierung aus dieser Sitzung wurden nicht geschrieben. Der Export verwendet die Georeferenzierung der Datei oder lokale Koordinaten.';
  setLocale('de');
  const shown = async (schemaVersion: 'IFC4' | 'IFC2X3', georef: Georef) =>
    (await resolveStepExportSource({ ...model, schemaVersion }, () => null, georef)).shownWarnings.map((warning) => shownWarning(warning));
  assert.deepEqual(await shown('IFC4', UNSUPPORTED), [UNSUPPORTED_DE]);
  assert.deepEqual(await shown('IFC4', NO_POSITION), [`${left} Für das neue IfcProjectedCRS wurde keine Position angegeben.`]);
  assert.deepEqual(await shown('IFC2X3', UNSUPPORTED), [left]);
});

test('#14603 an unrewritten georeferencing property set warning follows the viewer language while scripts stay English', async () => {
  const withUnit = `#40=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),#2);
#51=IFCPROPERTYSET('0Conv00000000000000001',$,'ePSet_MapConversion',$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('0ConvRel00000000000001',$,$,$,(#40),#51);`;
  const { stats, shownWarnings } = await exportModelStep({
    modelId: 'm',
    dataStore: await store('$', withUnit),
    scheduleState: null,
    options: { schema: 'IFC4', applyMutations: true, georefMutations: { projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } } },
  });
  const english = 'The georeferencing property sets of this file (ePSet_MapConversion) were not updated and still state their earlier values beside the written IfcMapConversion: one of their georeferencing properties carries its own Unit.';
  assert.deepEqual(stats.warnings, [english]);
  assert.deepEqual(shownWarnings.map(englishWarning), [english]);
  for (const tag of TAGS) {
    setLocale(tag);
    const localized = shownWarning(shownWarnings[0]!);
    assert.notEqual(localized, english, tag);
    for (const word of [/ePSet_MapConversion/, /\bUnit\b/, /[^_]IfcMapConversion/]) assert.match(localized, word, tag);
    assert.doesNotMatch(localized, /exportWarning/, tag);
  }
});

test('#14777 quantity and set names are data, even when two different pairs give the same English line', async () => {
  const dataStore = await parseStep(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYNUMBER('X'' in ''Y',$,$,0.5,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Z',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);
#20=IFCQUANTITYNUMBER('X',$,$,0.5,$);
#22=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuN',$,'Y'' in ''Z',$,$,(#20));
#23=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuO',$,$,$,(#8),#22);
ENDSEC;
END-ISO-10303-21;`));
  const name = 'Nord: Quantity X';
  const merged = new MergedExporter([{ id: 'a', name, dataStore }]);
  const options = { schema: 'IFC4', projectStrategy: 'keep-first' } as const;
  for (const [prefix, { stats }] of [
    ['', new StepExporter(dataStore).export({ schema: 'IFC4' })],
    [name + ': ', await merged.exportAsync(options)],
  ] as const) {
    const lines = exportWarnings(stats).filter(w => englishWarning(w).includes('has no IfcQuantityNumber'));
    assert.equal(lines.length, 2);
    assert.equal(englishWarning(lines[0]), englishWarning(lines[1]));
    assert.ok(englishWarning(lines[0]).startsWith(prefix + "Quantity 'X' in 'Y' in 'Z'"));
    for (const tag of ['en', ...TAGS] as const) {
      setLocale(tag);
      const [first, second] = lines.map(line => shownWarning(line));
      assert.notEqual(first, second, tag);
      assert.ok(first.includes("X' in 'Y") && second.includes("Y' in 'Z"), tag);
      for (const line of [first, second]) {
        assert.ok(line.startsWith(tag === 'fr' && prefix ? name + ' : ' : prefix) && line.includes('0.5') && line.includes('#8'), tag);
        assert.doesNotMatch(line, /was left out|exportWarning|\{(?:name|owner|value)\}/);
      }
    }
  }
});
