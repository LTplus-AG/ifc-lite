/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What became of edits, schedule data and an anonymized model is said in the viewer language, while scripts still read English (#14777). */

import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { exportAnonymizedSubset, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { parseStep } from '@/test/agent-tools-fixture';
import { exportWarnings } from './export-warnings.js';
import { englishWarning, shownWarning } from './shown-warning.js';

const TAGS = ['de', 'fr', 'it', 'ru'] as const;
before(async () => { for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default); });
afterEach(() => setLocale('en'));

const guid = (key: string) => key.padEnd(22, '0');
const store = (records: readonly string[], schema = 'IFC4') => parseStep(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'M',$,$,$,$,$,#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;
`));

/** The lines of an export in German, and a check that no language leaves one in English or with an unfilled value. */
function germanLines(stats: Parameters<typeof exportWarnings>[0]): string[] {
  const shown = exportWarnings(stats);
  assert.deepEqual(shown.map(englishWarning), stats.warnings);
  for (const tag of TAGS) {
    setLocale(tag);
    for (const [index, warning] of shown.entries()) {
      const line = shownWarning(warning);
      assert.notEqual(line, stats.warnings[index], tag);
      assert.doesNotMatch(line, /[{}]|exportWarning/, tag);
    }
  }
  setLocale('de');
  return shown.map((warning) => shownWarning(warning));
}

test('#14777 a rounded value is reported in the language of the user', async () => {
  const dataStore = await store([`#20=IFCWALL('${guid('wall')}',$,'W',$,$,$,$,$,$);`]);
  const view = new MutablePropertyView(null, 'm');
  view.setProperty(20, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);
  assert.deepEqual(germanLines(new StepExporter(dataStore, view).export({ schema: 'IFC4' }).stats), [
    `Eigenschaft „Layers“ in „Pset_A“ von #20 (${guid('wall')}): 2.5 wurde als 3 geschrieben, weil diese Eigenschaft nur ganze Zahlen aufnimmt.`,
  ]);
});

test('#14777 lost schedule data is reported in the language of the user', async () => {
  const { stats } = new StepExporter(await store([
    `#30=IFCORDERACTION('${guid('order')}',$,$,$,$,'T1',$,$,.F.,$,'A7');`,
  ], 'IFC2X3')).export({ schema: 'IFC4' });
  const lines = germanLines({ ...stats, warnings: stats.warnings.filter((line) => line.includes('IfcOrderAction')) });
  assert.deepEqual(lines, ['IfcOrderAction-Einträge wurden als IfcTask geschrieben (1). In der exportierten Datei fehlen ihre Werte für: ActionID.']);
});

test('#14777 an anonymized export says in the language of the user which position it left', async () => {
  const { stats } = exportAnonymizedSubset(await store([
    `#20=IFCWALL('${guid('wall')}',$,'W',$,$,#30,$,$,$);`, '#30=IFCGRIDPLACEMENT($,$);',
  ]), new Set([1, 20]));
  assert.deepEqual(germanLines(stats), [
    'Die oberste Platzierung #30 (IFCGRIDPLACEMENT) wurde nicht auf den Ursprung gesetzt, weil das nur mit IfcLocalPlacement geht. Die absolute Position steht weiterhin in der Datei.',
  ]);
});

test('#16106 says how much too small or too large elements are, with numbers in the format of the language', () => {
  const line = (code: 'deletedProjectElements' | 'deletedProjectMap', factor: string, unit = 'm', readIn = 'mm') => exportWarnings({
    warnings: ['x'], warningDetails: [{ message: 'x', code, params: { project: '#1', unit, readIn, factor, total: 128 } }],
  })[0];
  const said = (locale: string, factor: string) => {
    setLocale(locale);
    return shownWarning(line('deletedProjectElements', factor)).replace(/^.*?\bmm\b[^.]*\. /, '');
  };
  assert.equal(said('en', '0.001'), 'This makes the elements 1000 times too small (elements affected: 128).');
  assert.equal(said('en', '3.28084'), 'This makes the elements 3.28084 times too large (elements affected: 128).');
  assert.equal(said('de', '0.001'), 'Dadurch sind die Bauteile 1000-mal zu klein (betroffene Bauteile: 128).');
  assert.equal(said('de', '0.3048'), 'Dadurch sind die Bauteile 3,28084-mal zu klein (betroffene Bauteile: 128).');
  // A third, as the exporter rounds it, is three times and not 3.000003; the two feet still differ.
  assert.equal(said('de', '0.333333'), 'Dadurch sind die Bauteile 3-mal zu klein (betroffene Bauteile: 128).');
  assert.equal(said('de', '0.999998'), 'Dadurch sind die Bauteile 1,000002-mal zu klein (betroffene Bauteile: 128).');
  assert.equal(said('fr', '0.3048'), 'Les éléments sont donc 3,28084 fois trop petits (éléments concernés : 128).');
  assert.equal(said('it', '1000'), 'Gli elementi sono quindi 1000 volte troppo grandi (elementi interessati: 128).');
  assert.equal(said('ru', '0.001'), 'Поэтому элементы в 1000 раз меньше, чем нужно (затронуто элементов: 128).');
  assert.equal(said('ru', '0.333333'), 'Поэтому элементы в 3 раза меньше, чем нужно (затронуто элементов: 128).');
  assert.equal(said('ru', '3.28084'), 'Поэтому элементы в 3,28084 раза больше, чем нужно (затронуто элементов: 128).');

  const map = line('deletedProjectMap', '0.001', '0.304801 m', 'm');
  setLocale('de');
  assert.match(shownWarning(map), /Längen in 0,304801 m und .* auf Längen in m angewendet\..*\(Faktor 0,001\)\.$/);
  // The same warning after a change of the language, and for scripts.
  setLocale('en');
  assert.match(shownWarning(map), /lengths in 0\.304801 m .*\(factor 0\.001\)\.$/);
  assert.equal(englishWarning(map), 'x');
});

test('#16082 what a deleted project leaves in another length unit is reported in the language of the user', async () => {
  const left = async (unit: string) => {
    const dataStore = await store([
      `#30=IFCPROJECT('${guid('annex')}',$,'Annex',$,$,$,$,(#40),#31);`, '#31=IFCUNITASSIGNMENT((#32));', `#32=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,${unit});`,
      `#33=IFCSITE('${guid('site')}',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`, `#34=IFCRELAGGREGATES('${guid('rel')}',$,$,$,#30,(#33));`,
      "#40=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#41,$);", '#41=IFCAXIS2PLACEMENT3D(#42,$,$);', '#42=IFCCARTESIANPOINT((0.,0.,0.));',
      "#43=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);", '#44=IFCMAPCONVERSION(#40,#43,2600000.,1200000.,400.,$,$,1.);',
    ]);
    const view = new MutablePropertyView(null, 'm');
    view.deleteEntity(30);
    return germanLines(new StepExporter(dataStore, view).export({ schema: 'IFC4' }).stats).filter((line) => line.startsWith('IfcProject '));
  };
  assert.deepEqual(await left('.METRE.'), [
    'IfcProject #30 "Annex" wurde gelöscht, aber seine Bauteile bleiben in der Datei. Die Zahlen sind in mm und werden jetzt in m gelesen. Dadurch sind die Bauteile 1000-mal zu groß (betroffene Bauteile: 1).',
    'IfcProject #30 "Annex" wurde gelöscht, aber seine IfcMapConversion bleibt in der Datei. Die Werte gelten für Längen in mm und werden jetzt auf Längen in m angewendet. Lage und Größe auf der Karte sind dadurch falsch (Faktor 1000).',
  ]);
  assert.deepEqual(await left('.CUBIT.'), [
    'IfcProject #30 "Annex" wurde gelöscht, aber seine Bauteile bleiben in der Datei. Die Längeneinheit ihrer Zahlen oder die, in der sie jetzt gelesen werden, ist nicht lesbar. Die Größen können also falsch sein (betroffene Bauteile: 1).',
    'IfcProject #30 "Annex" wurde gelöscht, aber seine IfcMapConversion bleibt in der Datei. Die Längeneinheit, für die sie gilt, oder die, auf die sie jetzt angewendet wird, ist nicht lesbar. Lage und Größe auf der Karte können also falsch sein.',
  ]);
});
