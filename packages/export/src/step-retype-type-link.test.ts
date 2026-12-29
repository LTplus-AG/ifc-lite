// SPDX-License-Identifier: MPL-2.0

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

async function exportRetyped(
  bytes: ArrayBuffer,
  retypes: Array<{ entityId: number; entityType: string }>,
  edit?: (view: MutablePropertyView) => void,
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5' = 'IFC4',
) {
  const store = await new IfcParser().parseColumnar(bytes, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  view.importMutations(JSON.stringify({ mutations: retypes.map(retype => ({ type: 'UPDATE_ENTITY_TYPE', ...retype })) }));
  edit?.(view);
  const result = new StepExporter(store, view).export({ schema });
  return { lines: new TextDecoder().decode(result.content).split('\n'), warnings: result.stats.warnings };
}

async function exportRetype(
  members: string | null,
  entityType: string,
  edit?: (view: MutablePropertyView) => void,
) {
  const guid = '2VQ9wAx1j4Bh3OB5NYQuhQ';
  const source = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXz',$,'Wall A',$,$,$,$,$,.STANDARD.);
#2=IFCWALL('0uK8j9R5T5E8Gf7Ybq5ZpA',$,'Wall B',$,$,$,$,$,.STANDARD.);
#3=IFCWALLTYPE('0YvctVUKr0kugbFTf53O9L',$,'Wall Type',$,$,$,$,$,$,.STANDARD.);
${members === null ? '' : `#4=IFCRELDEFINESBYTYPE('${guid}',$,$,$,(${members}),#3);`}
ENDSEC;
END-ISO-10303-21;
`;
  const { lines, warnings } = await exportRetyped(new TextEncoder().encode(source).buffer, [{ entityId: 1, entityType }], edit);
  return { lines, relation: lines.find(line => line.startsWith('#4=')), warnings };
}

describe('STEP type-assignment retyping #11500', () => {
  it.each([false, true])('preserves a refused occurrence or type retype (assigned type: %s) #11500', async assigned => {
    const bad = "NOT_A_STEP_VALUE,$,$";
    const wall = `#11=IFCWALL('g',$,${assigned ? "'wall',$,$" : bad},$,$,$,.STANDARD.);`;
    const type = `#13=IFCWALLTYPE('t',$,${assigned ? bad : "'type',$,$"},$,$,$,$,.STANDARD.);`;
    const rel = "#4=IFCRELDEFINESBYTYPE('r',$,$,$,(#11),#13);";
    const source = ["ISO-10303-21;", "HEADER;", "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;", rel, wall, type, "ENDSEC;", "END-ISO-10303-21;"].join('\n');
    const { lines, warnings } = await exportRetyped(new TextEncoder().encode(source).buffer,
      [{ entityId: assigned ? 13 : 11, entityType: assigned ? 'IfcDoorType' : 'IfcDoor' }]);
    expect(lines).toContain(assigned ? type : wall);
    expect(warnings.join('\n')).toContain('argument list');
    expect(lines).toContain(rel);
    expect(warnings.join('\n')).not.toContain('lost its type assignment');
  });

  it.each([
    ['IFC2X3', false], ['IFC2X3', true], ['IFC4', false], ['IFC4', true], ['IFC4X3', false], ['IFC4X3', true],
    ['IFC5', false], ['IFC5', true],
  ] as const)('removes forward references to an emptied %s assignment (created: %s) #11500', async (schema, created) => {
    const source = [
      'ISO-10303-21;', 'HEADER;', `FILE_SCHEMA(('${schema === 'IFC5' ? 'IFC4' : schema}'));`, 'ENDSEC;', 'DATA;',
      "#1=IFCWALL('w',$,$,$,$,$,$,$,.STANDARD.);",
      "#2=IFCWALLTYPE('t',$,$,$,$,$,$,$,$,.STANDARD.);",
      "#3=IFCDOCUMENTREFERENCE($,$,$,$,$);",
      "#4=IFCRELASSOCIATESDOCUMENT('mixed',$,$,$,(#9,#1),#3);",
      "#5=IFCRELASSOCIATESDOCUMENT('sole',$,$,$,(#9),#3);",
      "#7=IFCRELASSOCIATESDOCUMENT('transitive',$,$,$,(#5),#3);",
      ...(created ? [] : ["#9=IFCRELDEFINESBYTYPE('assignment',$,$,$,(#1),#2);"]),
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const { lines, warnings } = await exportRetyped(new TextEncoder().encode(source).buffer,
      [{ entityId: 1, entityType: 'IfcSlab' }], view => {
        if (created) view.restoreNewEntity({ expressId: 9, type: 'IfcRelDefinesByType',
          attributes: ['assignment', null, null, null, ['#1'], '#2'] });
      }, schema);
    expect(lines).toContain('ISO-10303-21;');
    expect(lines.some(line => line.includes(`FILE_SCHEMA(('${schema}'))`))).toBe(true);
    expect(lines.some(line => line.startsWith('#1=IFCSLAB('))).toBe(true);
    expect(lines.some(line => line.startsWith('#9='))).toBe(false);
    expect(lines).toContain("#4=IFCRELASSOCIATESDOCUMENT('mixed',$,$,$,(#1),#3);");
    expect(lines.some(line => line.startsWith('#5=') || line.startsWith('#7='))).toBe(false);
    expect(warnings.some(w => w.includes('Relationship #9'))).toBe(true);
  });

  it.each([
    ['#1', 'IfcSlab', null],
    ['#1,/* keep #1,) */ #2', 'IfcSlab', '/* keep #1,) */ #2'],
    ['#1,#2', 'IfcWallStandardCase', '#1,#2'],
  ] as const)('handles a commented RelatedObjects slot (%s, %s) #11500', async (members, target, kept) => {
    const relation = (items: string) => `#4=IFCRELDEFINESBYTYPE('r',$,$,$,/* before */(${items})/* after, ) */,/* type */#3);`;
    const bytes = new TextEncoder().encode([
      'ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCWALL('w',$,$,$,$,$,$,$,.STANDARD.);", "#2=IFCWALL('x',$,$,$,$,$,$,$,.STANDARD.);",
      "#3=IFCWALLTYPE('t',$,$,$,$,$,$,$,$,.STANDARD.);", relation(members), 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n')).buffer;
    const { lines, warnings } = await exportRetyped(bytes, [{ entityId: 1, entityType: target }]);
    expect(lines.some(line => line.startsWith(`#1=${target.toUpperCase()}(`))).toBe(true);
    expect(lines.find(line => line.startsWith('#4='))).toBe(kept === null ? undefined : relation(kept));
    expect(warnings.filter(w => w.includes('lost its type assignment'))).toHaveLength(target === 'IfcSlab' ? 1 : 0);
  });

  it('keeps the other typed wall in a mixed relationship', async () => {
    const { lines, relation, warnings } = await exportRetype('#1,#2', 'IfcSlab');
    expect(lines.some(line => line.startsWith('#1=IFCSLAB('))).toBe(true);
    expect(relation).toMatch(/\(#2\),#3\);$/);
    expect(warnings.join('\n')).toContain('Relationship #4 (IFCRELDEFINESBYTYPE) lost its type assignment to #3 for #1');
  });

  it('withholds and reports a relationship with no valid members left', async () => {
    const { lines, relation, warnings } = await exportRetype('#1', 'IfcSlab');
    expect(lines.some(line => line.startsWith('#3=IFCWALLTYPE('))).toBe(true);
    expect(relation).toBeUndefined();
    expect(warnings.join('\n')).toContain('The empty relationship was withheld.');
  });

  it.each([
    ['(#3)', true], ['/* type */ ( #3 /* , */ )', true], ['(#3,#5)', false], ["('#3')", false],
  ])('reads the type of a relationship that lists it as %s #14448', async (type, removed) => {
    const bytes = new TextEncoder().encode([
      'ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCWALL('w',$,$,$,$,$,$,$,.STANDARD.);", "#2=IFCWALL('x',$,$,$,$,$,$,$,.STANDARD.);",
      "#3=IFCWALLTYPE('t',$,$,$,$,$,$,$,$,.STANDARD.);", "#5=IFCWALLTYPE('u',$,$,$,$,$,$,$,$,.STANDARD.);",
      `#4=IFCRELDEFINESBYTYPE('r',$,$,$,(#1,#2),${type});`, 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n')).buffer;
    const { lines, warnings } = await exportRetyped(bytes, [{ entityId: 1, entityType: 'IfcSlab' }]);
    expect(lines).toContain(`#4=IFCRELDEFINESBYTYPE('r',$,$,$,(${removed ? '#2' : '#1,#2'}),${type});`);
    expect(warnings.filter(w => w.includes('lost its type assignment'))).toHaveLength(removed ? 1 : 0);
  });

  it('retains an assignment to a valid parent type', async () => {
    const { lines, relation, warnings } = await exportRetype('#1', 'IfcWallStandardCase');
    expect(lines.some(line => line.startsWith('#1=IFCWALLSTANDARDCASE('))).toBe(true);
    expect(relation).toMatch(/\(#1\),#3\);$/);
    expect(warnings.join('\n')).not.toContain('lost its type assignment');
  });

  it('filters an edited relationship after applying the edited member list', async () => {
    const { relation, warnings } = await exportRetype('#1,#2', 'IfcSlab', view => {
      view.setPositionalAttribute(4, 4, ['#1']);
    });
    expect(relation).toBeUndefined();
    expect(warnings.join('\n')).toContain('The empty relationship was withheld.');
  });

  it('keeps the valid member in a newly created relationship', async () => {
    const { relation, warnings } = await exportRetype(null, 'IfcSlab', view => {
      view.restoreNewEntity({
        expressId: 4,
        type: 'IfcRelDefinesByType',
        attributes: ['2VQ9wAx1j4Bh3OB5NYQuhQ', null, null, null, ['#1', '#2'], '#3'],
      });
    });
    expect(relation).toMatch(/\(#2\),#3\);$/);
    expect(warnings.join('\n')).toContain('lost its type assignment to #3 for #1');
  });

  it('detaches the wall and door types in the authored door fixture', async (context) => {
    const fixture = new URL('../../../tests/models/various/issue-604-door.ifc', import.meta.url);
    if (!existsSync(fixture)) {
      context.skip('Run pnpm fixtures to fetch various/issue-604-door.ifc.');
      return;
    }
    const { lines, warnings } = await exportRetyped(Uint8Array.from(readFileSync(fixture)).buffer, [
      { entityId: 55, entityType: 'IfcSlab' },
      { entityId: 2390, entityType: 'IfcWindow' },
    ]);
    for (const prefix of ['#55=IFCSLAB(', '#2390=IFCWINDOW(', '#73=IFCWALLTYPE(', '#2333=IFCDOORTYPE(']) {
      expect(lines.some(line => line.startsWith(prefix))).toBe(true);
    }
    for (const id of [2424, 2425]) {
      expect(lines.some(line => line.startsWith(`#${id}=IFCRELDEFINESBYTYPE(`))).toBe(false);
      expect(warnings.some(warning => warning.includes(`Relationship #${id} (IFCRELDEFINESBYTYPE) lost its type assignment`))).toBe(true);
    }
  });
});
