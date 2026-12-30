// SPDX-License-Identifier: MPL-2.0
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
console.log = console.info = console.error;
const lib = createRequire(import.meta.url)(
  process.env.WEB_IFC ? resolve(process.env.WEB_IFC) : 'web-ifc',
);
const api = new lib.IfcAPI();
await api.Init();
const cases = {};
for (const name of ['base', 'renumbered', 'reassigned']) {
  const model = api.OpenModel(
    Uint8Array.from(readFileSync(resolve(process.argv[2], name + '.ifc'))),
  );
  assert.ok(model >= 0);
  try {
    const read = (id) => api.GetLine(model, id);
    function lines(type) {
      const ids = api.GetLineIDsWithType(model, type);
      return Array.from({ length: ids.size() }, (_, i) => read(ids.get(i)));
    }
    const levels = lines(lib.IFCRELCONTAINEDINSPATIALSTRUCTURE);
    const definitions = lines(lib.IFCRELDEFINESBYPROPERTIES);
    cases[name] = [...lines(lib.IFCWALL), ...lines(lib.IFCBEAM)].map((row) => {
      const links = (rels) =>
        rels.filter((r) =>
          (r.RelatedElements ?? r.RelatedObjects).some((ref) => ref.value === row.expressID),
        );
      const levelsFor = links(levels);
      assert.equal(levelsFor.length, 1);
      const sets = links(definitions)
        .map((r) => read(r.RelatingPropertyDefinition.value))
        .filter((s) => s.Name.value === 'Bench');
      assert.equal(sets.length, 1);
      const props = Object.fromEntries(
        sets[0].HasProperties.map((ref) => {
          const p = read(ref.value);
          return [p.Name.value, p.NominalValue.value];
        }),
      );
      return {
        GlobalId: row.GlobalId.value,
        type: api.GetNameFromTypeCode(row.type),
        Name: row.Name.value,
        storey: read(levelsFor[0].RelatingStructure.value).GlobalId.value,
        Mark: props.Mark,
        Factor: props.Factor,
      };
    });
  } finally {
    api.CloseModel(model);
  }
}
process.stdout.write(JSON.stringify({ version: 1, cases }));
