/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a schema conversion or a merge changed is said in the viewer language, while scripts still read English (#14777). */

import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { MergedExporter, StepExporter, type MergeModelInput } from '@ifc-lite/export';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { parseStep } from '@/test/agent-tools-fixture';
import { exportWarnings } from './export-warnings.js';
import { englishWarning, shownWarning } from './shown-warning.js';

const TAGS = ['de', 'fr', 'it', 'ru'] as const;
before(async () => { for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default); });
afterEach(() => setLocale('en'));

const guid = (key: string) => key.padEnd(22, '0');
const store = (records: readonly string[]) => parseStep(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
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

test('#14777 a conversion says in the language of the user what IFC2X3 could not hold', async () => {
  const { stats } = new StepExporter(await store([
    '#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));',
    '#21=IFCTRIANGULATEDFACESET(#20,((0.,0.,1.)),$,((1,3,2)),$);',
    `#40=IFCGEOGRAPHICELEMENT('${guid('terrain')}',$,'T',$,$,$,$,$,.TERRAIN.);`,
  ])).export({ schema: 'IFC2X3' });
  const lines = germanLines(stats);
  for (const line of [
    'Nicht geschrieben: Normals (1). IFC2X3 kennt keine Entsprechung für Normalen, Punktbezeichnungen, Farben oder Texturen eines tessellierten Flächensatzes.',
    'Enum-Werte, die das Zielschema nicht kennt, wurden weggelassen, weil das Attribut dort optional ist (1): IFCBUILDINGELEMENTPROXY.CompositionType .TERRAIN. (← IFCGEOGRAPHICELEMENT.PredefinedType).',
  ]) assert.ok(lines.includes(line), lines.join('\n'));
});

test('#14777 a merge says in the language of the user which storeys and records it changed', async () => {
  const model = async (id: string, label: string, height: string, extra: readonly string[] = []): Promise<MergeModelInput> => ({ id, name: id, dataStore: await store([
    `#20=IFCBUILDING('${guid('building')}',$,'H',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#21=IFCBUILDINGSTOREY('${guid(`storey${id}`)}',$,${label},$,$,$,$,$,.ELEMENT.,${height});`,
    `#22=IFCRELAGGREGATES('${guid(`p${id}`)}',$,$,$,#1,(#20));`, `#23=IFCRELAGGREGATES('${guid(`b${id}`)}',$,$,$,#20,(#21));`, ...extra,
  ]) });
  const { stats } = await new MergedExporter([
    await model('Nord', "'EG'", '3.'), await model('Ost', '$', '3.5', ["#30=IFCMATERIAL('A',$,$);", "#30=IFCMATERIAL('B',$,$);"]),
  ]).exportAsync({ schema: 'IFC4' });
  const lines = germanLines(stats);
  for (const line of [
    'Ost: #30 kommt in der Quelle mehrmals vor. Nur der letzte Eintrag wurde geschrieben, alle früheren wurden weggelassen.',
    'Geschosse wurden mit einem Geschoss des ersten Modells auf anderer Höhe zusammengeführt (1): – (3.5 m) → "EG" (3 m). Die Bauteile sind jetzt dort aufgeführt.',
  ]) assert.ok(lines.includes(line), lines.join('\n'));
});
