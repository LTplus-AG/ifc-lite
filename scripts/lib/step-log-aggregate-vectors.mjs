// SPDX-License-Identifier: MPL-2.0

// #15337. Generate the shared writer tests from EXPRESS declarations, independently
// of the production slot masks. Check the token shape, not cardinality or referents.
// Each example is [source token, positional value, positional token, named value,
// named token (null means refuse)]. Keep all three tokens distinct.
const examples = {
  reference: ['(#14)', ['#14', '#18'], '(#14,#18)', '#18', '(#18)'],
  points: ['(#14)', ['#14', '#18'], '(#14,#18)', '#18', null],
  text: ["('A')", ['B'], "('B')", 'C', null],
  real: ['(1.5,2.5)', [3.5, 4.5], '(3.5,4.5)', '5.5', null],
  integer: ['(1,2,3)', [4, 5, 6], '(4,5,6)', '7', null],
  binary: ['("0FF")', [], '()', 'FF', null],
  value: ["(IFCLABEL('A'))", [{ typed: { type: 'IfcLabel', value: 'B' } }], "(IFCLABEL('B'))", '#18', null],
  bending: ['(IFCLENGTHMEASURE(1.5))', [{ typed: { type: 'IfcLengthMeasure', value: 2.5 } }], '(IFCLENGTHMEASURE(2.5))', '3', null],
  segment: ['(IFCLINEINDEX((1,2)))', [{ typed: { type: 'IfcLineIndex', value: [2, 3] } }], '(IFCLINEINDEX((2,3)))', '#18', null],
  grid: ['((#14,#18),(#21,#22))', [['#18', '#14'], ['#21', '#22']], '((#18,#14),(#21,#22))', '#18', null],
  indices: ['((1,2,3))', [[4, 5, 6]], '((4,5,6))', '7', null],
  matrix: ['((1.5,2.5))', [[3.5, 4.5]], '((3.5,4.5))', '5.5', null],
};

export function aggregateVectors(registries, resolveExpressBase) {
  const rows = [];
  for (const [i, registry] of registries.entries()) {
    const schema = ['IFC2X3', 'IFC4', 'IFC4X3'][i];
    const admitsRef = type => !!registry.entities[type] || !!registry.selects[type]?.some(admitsRef);
    const example = (entity, type) => {
      // #15069 retains the named OffsetValues refusal, even for a reference.
      if (entity === 'IfcOffsetCurveByDistances') return 'points';
      if (admitsRef(type)) return 'reference';
      if (type === 'IfcSegmentIndexSelect') return 'segment';
      if (type === 'IfcBendingParameterSelect') return 'bending';
      if (type === 'IfcValue' || type === 'IfcSimpleValue') return 'value';
      if (type === 'IfcCompoundPlaneAngleMeasure') return 'integer';
      const leaf = type.replace(/\[\]$/, '');
      const base = resolveExpressBase(leaf, registry) ?? leaf;
      if (base === 'STRING') return 'text';
      if (base.startsWith('BINARY')) return 'binary';
      if (base === 'INTEGER') return type === leaf ? 'integer' : 'indices';
      if (base === 'REAL' || base === 'NUMBER') return type === leaf ? 'real' : 'matrix';
      if (registry.entities[leaf]) return 'grid';
      throw new Error(`No aggregate example for ${entity}.${type}`);
    };
    for (const entity of Object.values(registry.entities)) {
      const attrs = entity.allAttributes ?? entity.attributes;
      attrs.forEach((a, index) => {
        if (a.isList || a.isSet || a.isArray || /^(LIST|SET|ARRAY)\b/.test(registry.types[a.type] ?? '')) {
          rows.push([schema, entity.name, a.name, index, attrs.length, example(entity.name, a.type)]);
        }
      });
    }
  }
  return `{\n"examples": ${JSON.stringify(examples, null, 2)},\n"slots": [\n${rows.map(row => JSON.stringify(row)).join(',\n')}\n]\n}\n`;
}
