// SPDX-License-Identifier: MPL-2.0
// Build the inline descriptors for this controlled definition. No remote imports at load time.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { examples } from './examples.mjs';
const { CORE_SCHEMAS, definitionKey, inputSchema, lower } = await import(
  pathToFileURL(examples + 'lib.mjs')
);
const stock = {};
for (const [name, digest] of Object.entries({
  'ifc@v5a': '7ada4aea92eefd97e1bc0e4f18bc280ec869cfe7a443250da8f0e4b429cf047a',
  'prop@v5a': '5bd444faf1b515b20f441b4293bdcc9874a888618017d3822d94b15a794d96c2',
  'usd@v1': 'ec9d50cd00e20c8b7fefd0eca1ca0246d2153c93739f6b4e62721f775e58b3cc',
})) {
  const file = readFileSync(homedir() + '/.cache/ifcx-param/schemas/' + name + '.ifcx');
  if (createHash('sha256').update(file).digest('hex') !== digest)
    throw new Error('Schema digest mismatch: ' + name);
  Object.assign(stock, JSON.parse(file).schemas);
}
const schemas = {};
for (const key of [
  'bsi::ifc::class',
  'usd::xformop',
  'usd::usdgeom::mesh',
  ...['Width', 'Height', 'Length', 'Name'].map((n) => 'bsi::ifc::prop::' + n),
  ...['definition', 'ref', 'catalog', 'bakeProfile', 'derived', 'baked'].map((n) => 'ifcxparam::' + n),
]) {
  schemas[key] = stock[key] ?? CORE_SCHEMAS[key];
  if (!schemas[key]) throw new Error('Missing schema ' + key);
}
const { doc } = lower(JSON.parse(readFileSync(new URL('original.json', import.meta.url))));
for (const [name, input] of Object.entries(doc.inputs)) {
  const [family, schema] = inputSchema(input);
  schemas['ifcxparam::' + family + '::' + definitionKey(doc.id) + '::' + name] = schema;
}
writeFileSync(
  new URL('../../apps/viewer/src/lib/product/schemas.json', import.meta.url),
  JSON.stringify(schemas, null, 2) + '\n',
);
