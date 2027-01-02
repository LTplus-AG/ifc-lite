// SPDX-License-Identifier: MPL-2.0
// #15337. The Rust mutation-log writer runs these same EXPRESS-derived cases.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { IfcParser, getSchemaRegistryForVersion, type IfcAttributeValue } from '@ifc-lite/parser';
import { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';
import { StepExporter } from './step-exporter.js';

const schemas = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
type Schema = typeof schemas[number];
type Slot = [Schema, string, string, number, number, string];
const { examples, slots }: {
  examples: Record<string, [string, IfcAttributeValue[], string, string, string | null]>;
  slots: Slot[];
} = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/step_log_aggregates.json', import.meta.url), 'utf8'));

it.each(schemas)('%s writes or reports every aggregate in all three edit orders (#15337)', schema => {
  const registry = getSchemaRegistryForVersion(schema);
  const rows = slots.filter(([version]) => version === schema);
  const declared = Object.values(registry.entities).flatMap(entity => (entity.allAttributes ?? entity.attributes)
    .flatMap((a, index) => a.isSet || a.isList || a.isArray || /^(LIST|SET|ARRAY)\b/.test(registry.types[a.type] ?? '')
      ? [[entity.name, a.name, index]] : []));
  expect(rows.map(([, type, name, index]) => [type, name, index])).toEqual(declared);
  expect(rows.length).toBeGreaterThan(370);

  const failures: string[] = [];
  for (const [, type, name, index, arity, kind] of rows) {
    const [original, values, positional, input, named] = examples[kind];
    const line = (id: number, token: string) => {
      const args = Array<string>(arity).fill('$');
      args[index] = token;
      return `#${id}=${type.toUpperCase()}(${args.join(',')});`;
    };
    for (const order of ['N', 'PN', 'NP']) {
      const view = new MutablePropertyView(null, 'aggregate');
      const ref = { expressId: 50, type, byteOffset: 0, byteLength: line(50, original).length, lineNumber: 1 };
      new StoreEditor({ schemaVersion: schema, entityIndex: { byId: new Map([[50, ref]]) } }, view);
      const created = view.createEntity(type, Array(arity).fill(null)).expressId;
      for (const id of [50, created]) {
        for (const edit of order) {
          if (edit === 'N') view.setAttribute(id, name, input);
          else view.setPositionalAttribute(id, index, values);
        }
        const source = id === 50;
        const result = source ? effectiveSourceRecord(view, id, line(id, original), type, schema)
          : effectiveCreatedRecord(view, id, schema)!;
        const expected = order === 'NP' ? positional : named;
        const token = expected ?? (order === 'PN' ? positional : source ? original : '$');
        const reported = result.notWritten.length === 1 && result.notWritten[0].startsWith(name + ' = ');
        if (result.text !== line(id, token) || (expected === null ? !reported : result.notWritten.length !== 0)) {
          failures.push(`${type}.${name} ${order} expected ${token}, got ${result.text} ${result.notWritten}`);
        }
      }
    }
  }
  expect(failures.slice(0, 8), `${failures.length} aggregate writes failed`).toEqual([]);
});

it.each(['IFC2X3', 'IFC4'] as const)('%s keeps the mixed SELECT Styles aggregate in a saved file (#15337)', async schema => {
  const data = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#14=IFCSURFACESTYLE('Old',.BOTH.,());
#16=IFCPRESENTATIONSTYLEASSIGNMENT((#14));
#18=IFCSURFACESTYLE('New',.BOTH.,());
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer);
  for (const input of ['#18', '(#18)']) {
    const view = new MutablePropertyView(null, 'styles');
    const editor = new StoreEditor(store, view);
    editor.setPositionalAttribute(16, 0, ['#14', '#18']);
    editor.setAttribute(16, 'Styles', input);
    const { content, stats } = new StepExporter(store, view).export({ schema });
    expect(new TextDecoder().decode(content)).toContain('#16=IFCPRESENTATIONSTYLEASSIGNMENT((#18));');
    expect(stats.warnings.filter(w => w.includes('Styles'))).toEqual([]);
  }
});

interface EditCase {
  schemas: string[]; record: string; name: string; before: string; inputs: string[]; after: string | null;
}
const cases: EditCase[] = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/aggregate_edit_cases.json', import.meta.url), 'utf8'));

it.each(cases)('#15337 $name in $schemas with $inputs', async ({ schemas, record, name, before, inputs, after }) => {
  const line = (token: string) => '#50=' + record.replace('@', token) + ';';
  for (const schema of schemas) {
    const data = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${line(before)}\nENDSEC;\nEND-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer);
    for (const input of inputs) {
      const view = new MutablePropertyView(null, 'lists');
      new StoreEditor(store, view).setAttribute(50, name, input);
      const { content, stats } = new StepExporter(store, view).export({ schema: store.schemaVersion });
      expect(new TextDecoder().decode(content), `${schema} ${name} = ${input}`).toContain(line(after ?? before));
      expect(stats.warnings.filter(w => w.includes(`#50: attribute ${name} not written`))).toHaveLength(after === null ? 1 : 0);
    }
  }
});

it('keeps positional lists and clears through unrecorded edits, a snapshot and a STEP save (#15337)', async () => {
  const data = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPERSON('p','F','G',('A','B'),('Dr'),$,$,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer);
  const view = new MutablePropertyView(null, 'person');
  new StoreEditor(store, view);
  const created = view.createEntity('IfcPerson', ['q', 'F', 'G', ['X'], ['Prof'], null, null, null]).expressId;
  for (const id of [50, created]) {
    view.setPositionalAttribute(id, 3, ['C', 'D'], true);
    view.setPositionalAttribute(id, 4, null, true);
    view.setAttribute(id, 'MiddleNames', 'E', undefined, true);
    view.setAttribute(id, 'PrefixTitles', 'Sir', undefined, true);
  }
  const options = { sourceContentHash: 'sha256:' + '1'.repeat(64) };
  const restored = new MutablePropertyView(null, 'person');
  new StoreEditor(store, restored);
  restoreOverlay(restored, snapshotOverlay(view, options), options);
  const { content, stats } = new StepExporter(store, restored).export({ schema: 'IFC4' });
  const saved = new TextDecoder().decode(content);
  expect(saved).toContain("#50=IFCPERSON('p','F','G',('C','D'),$,$,$,$);");
  expect(saved).toContain(`#${created}=IFCPERSON('q','F','G',('C','D'),$,$,$,$);`);
  expect(stats.warnings.filter(w => w.includes('not written'))).toHaveLength(4);
});
