/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { splitStepTopLevel } from '@ifc-lite/encoding';
import { parseStep, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { getSchemaRegistryForVersion, IfcParser } from '@ifc-lite/parser';
import { editStructuralEntityInStore } from './structural-edit.js';

type Value = string | boolean | number | number[];
type Check = { id: number; type: string; index: number; name: string; value: Value; token: string | null };

// One sparse source record per edit target. Only the scalar slots are under
// test, including inherited ones. The group link makes IfcRelAssignsToGroup
// eligible for the structural editor. A load case must remain a LOAD_CASE.
it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('%s structural edits preserve non-text kinds (#14669)', async schema => {
  const registry = getSchemaRegistryForVersion(schema);
  const records = [
    '#1=IFCSTRUCTURALANALYSISMODEL($,$,$,$,$,.NOTDEFINED.,$,$,$);',
    "#2=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,#3);",
    '#3=IFCUNITASSIGNMENT((#4));',
    '#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ];
  const checks: Check[] = [];
  for (const entity of Object.values(registry.entities)) {
    const type = entity.name;
    if (![...(entity.inheritanceChain ?? []), type].some(name =>
      /^(IfcStructural|IfcBoundary|IfcRelConnectsStructural|IfcConnectionPointEccentricity$|IfcRelAssignsToGroup$)/.test(name))) continue;
    const attrs = entity.allAttributes ?? entity.attributes;
    const id = records.length + 1;
    const source = attrs.map(a => {
      if (a.name === 'RelatingGroup') return '#1';
      if (type === 'IfcStructuralLoadCase' && a.name === 'PredefinedType') return '.LOAD_CASE.';
      if (a.name === 'SelfIntersect') return '.U.';
      if (a.name === 'ObjectType') return "'Custom'";
      return '$';
    });
    records.push(`#${id}=${type.toUpperCase()}(${source.join(',')});`);
    attrs.forEach((attr, index) => {
      const { name } = attr;
      const check = (value: Value, token: string | null) => checks.push({ id, type, index, name, value, token });
      const values = registry.enums[attr.type];
      if (name.includes('Stiffness')) {
        const measure = registry.selects[attr.type]?.find(t => t !== 'IfcBoolean');
        check(2.5, schema === 'IFC2X3' ? '2.5' : measure!.toUpperCase() + '(2.5)');
        check(true, schema === 'IFC2X3' ? '-1.' : 'IFCBOOLEAN(.T.)');
      } else if (values) {
        const value = type === 'IfcStructuralLoadCase' && name === 'PredefinedType' ? 'LOAD_CASE' : values[0];
        check(value, '.' + value + '.');
      } else {
        let primitive = attr.type.replace(/\[\]/g, '');
        const seen = new Set<string>();
        while (registry.types[primitive] && !seen.has(primitive)) {
          seen.add(primitive);
          primitive = registry.types[primitive];
        }
        if (primitive === 'BOOLEAN') check(true, '.T.');
        if (primitive === 'LOGICAL') {
          // '$' and '*' were tokens here. The structural text change must
          // neither reject them nor write them as literal dollar/star names.
          check('*', '*');
          check('$', '$');
        }
        if (/^(REAL|NUMBER|INTEGER)$/.test(primitive)) {
          if (attr.isList || attr.isSet || attr.isArray) {
            // The editor only admits this one numeric aggregate.
            check([0.5, 1.5, 2.5], name === 'SelfWeightCoefficients' ? '(0.5,1.5,2.5)' : null);
          } else check(2.5, '2.5');
        }
      }
    });
  }
  const file = ['ISO-10303-21;', 'HEADER;', `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;', ...records, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'structural');
  const editor = new StoreEditor(store, view);
  const seenSlots = new Set<string>();
  const rounds: Check[][] = [[], []];
  for (const c of checks) {
    const key = c.type + '.' + c.name;
    rounds[seenSlots.has(key) ? 1 : 0].push(c);
    seenSlots.add(key);
  }
  for (const round of rounds) {
    for (const c of round) {
      const label = c.type + '.' + c.name;
      const edit = () => editStructuralEntityInStore(store, editor, c.id, { [c.name]: c.value });
      // Only the direct assignment is editable, even when the subtype
      // has the same structural group at the other end.
      if (c.type === 'IfcRelAssignsToGroupByFactor') expect(edit, label).toThrow(/not a live structural entity/);
      else if (c.token === null) expect(edit, label).toThrow(/requires three finite coefficients/);
      else expect(edit, label).not.toThrow();
    }
    const rows = parseStep(new TextDecoder().decode(new StepExporter(store, view).export({ schema }).content)).instances;
    for (const c of round) {
      const expected = c.type === 'IfcRelAssignsToGroupByFactor' ? '$' : c.token ?? '$';
      expect(splitStepTopLevel(rows.get(c.id)!.body)[c.index], c.type + '.' + c.name).toBe(expected);
    }
  }
  expect(checks.length).toBe({ IFC2X3: 176, IFC4: 152, IFC4X3: 152 }[schema]);
}, 30_000);
