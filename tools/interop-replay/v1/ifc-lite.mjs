// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

console.log = console.info = console.debug = console.error;
const load = name => import(pathToFileURL(resolve(process.env.IFC, 'packages', name, 'dist/index.js')));
const { IfcParser, extractPropertiesOnDemand } = await load('parser');
const { IfcTypeEnum, RelationshipType } = await load('data');
const cases = {};
for (const name of ['base', 'renumbered', 'reassigned']) {
  const bytes = readFileSync(resolve(process.argv[2], name + '.ifc'));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const { entities, relationships } = store;
  const ids = [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcBeam].flatMap(t => entities.getByType(t));
  cases[name] = ids.map(id => {
    const levels = relationships.getRelated(id, RelationshipType.ContainsElements, 'inverse');
    if (levels.length !== 1 || entities.getTypeName(levels[0]) !== 'IfcBuildingStorey') throw Error('Invalid containment for ' + id);
    const props = extractPropertiesOnDemand(store, id).filter(s => s.name === 'Bench').flatMap(s => s.properties);
    const value = key => {
      const hits = props.filter(p => p.name === key);
      if (hits.length !== 1) throw Error('Invalid property ' + key);
      return hits[0].value;
    };
    return { GlobalId: entities.getGlobalId(id), type: entities.getTypeName(id), Name: entities.getName(id),
      storey: entities.getGlobalId(levels[0]), Mark: value('Mark'), Factor: value('Factor') };
  });
}
process.stdout.write(JSON.stringify({ version: 1, cases }) + '\n');
