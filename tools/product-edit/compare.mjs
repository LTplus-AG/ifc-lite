// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
// Recompute without consuming precomputed flex answers or evaluating the baked records.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { examples } from './examples.mjs';
const { evaluator, evalPorts, runFlex, sourcePreimage, digestOf } = await import(
  pathToFileURL(examples + 'lib.mjs')
);
const read = (name) => JSON.parse(readFileSync(process.argv[2] + '/' + name + '.ifcx', 'utf8'));
for (const name of ['silencers', 'five-four', 'wide', 'type-scoped']) {
  const f = read(name);
  const byId = new Map(f.data.map((n) => [n.path, n]));
  const project = f.data[0];
  const doc = JSON.parse(f.data[1].attributes['ifcxparam::definition']);
  const flex = runFlex(doc, {});
  assert.equal(flex.length, 7);
  for (const r of flex) assert.deepEqual(r.problems, []);
  for (const side of ['A', 'B']) {
    const occurrence = byId.get(project.children[side]);
    const type = byId.get(occurrence.inherits.ductSilencerType);
    const attrs = { ...type.attributes, ...occurrence.attributes };
    const values = Object.fromEntries(
      Object.entries(attrs)
        .filter(([k]) => k.startsWith('ifcxparam::value::'))
        .map(([k, v]) => [k.split('::').at(-1), v]),
    );
    const { ev, run } = evaluator(doc, values);
    const js = run();
    const ports = evalPorts(doc, ev);
    const hash = digestOf(
      sourcePreimage(doc, { values, profile: project.attributes['ifcxparam::bakeProfile'] }),
    );
    const reference = JSON.parse(
      execFileSync('tools/product-edit/target/debug/product-edit', {
        input: JSON.stringify({ type, occurrence, original: name === 'type-scoped' }),
      }),
    );
    assert.deepEqual(js.checks, reference.presentation.checks);
    assert.deepEqual(ports, reference.stamp.ports);
    assert.equal(hash, reference.stamp.sourceHash);
    for (const k of ['articleNumber', 'gap', 'mass'])
      assert.equal(js.read(k), reference.presentation.derived[k], k);
  }
  console.log(
    name,
    execFileSync(process.execPath, [examples + 'verify.mjs', process.argv[2] + '/' + name + '.ifcx'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .at(-1),
  );
}
