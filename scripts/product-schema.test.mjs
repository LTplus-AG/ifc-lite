// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('each silencer input can be carried by a matching typed IFCX attribute', () => {
  const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
  const { id, inputs } = read('../tools/product-edit/original.json');
  const schemas = read('../apps/viewer/src/lib/product/schemas.json');
  const [domain, ...parts] = id.split('/');
  const prefix = ['ifcxparam', 'value', domain.split('.').reverse().join('.'), parts.join('.')].join('::');
  for (const [name, input] of Object.entries(inputs)) {
    const key = prefix + '::' + name;
    const schema = schemas[key]?.value;
    assert.ok(schema, key);
    if (input.type === 'length') {
      assert.equal(schema.quantityKind, 'Length', key);
      assert.equal(schema.dataType, 'Real', key);
    } else if (input.type === 'integer') {
      assert.equal(schema.dataType, 'Integer', key);
    } else {
      assert.equal(typeof input.default.member, 'string', key);
      assert.equal(schema.dataType, 'String', key);
    }
  }
});
