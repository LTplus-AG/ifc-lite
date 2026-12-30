/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import type { EvaluationFile, Evaluator } from '@ifc-lite/ifcx';
import * as param from 'ifcx-param';
import { createLocalParamHost, createLocalValues, type LocalKernel, type ValuesEvaluator } from './local.js';

type Loaded = Extract<ReturnType<ValuesEvaluator['load']>, { ok: true }>['document'];
type Flexed = ReturnType<Loaded['flex']>;

const FILE: EvaluationFile = { documents: ['{"id":"test"}'], meshes: ['mesh'] };
const FINE: Flexed = { diagnostics: [], unsupported: [], derived: { half: 1 }, sourceHash: 'hash', properties: { Width: 2 } };
const DEFINITION = JSON.stringify({ checks: { narrow: { message: { en: 'Too narrow' } } } });

/** Answers `flex` with `flexed`, and keeps what was loaded and freed. */
function fake(flexed: Flexed = FINE) {
  const log: string[] = [];
  const evaluator: ValuesEvaluator = {
    version: () => '0.5.0',
    load(doc, documents, { meshes }) {
      const text = typeof doc === 'string' ? doc : JSON.stringify(doc);
      if (text.includes('broken')) return { ok: false, diagnostics: [{ message: 'no class', diagnostic: { code: 'missing' } }], unsupported: [] };
      log.push(`load ${documents.length} ${meshes.length}`);
      return { ok: true, document: { canonical: `canonical ${text}`, flex: () => flexed, free: () => { log.push('free'); } } };
    },
  };
  return { evaluator, log };
}
const ask = (definition: string, file = FILE) => ({ definition, file, values: {}, profile: ['Body'] });

test('ifcx-param#95 keeps a definition loaded until another one or another file is asked for', async () => {
  const { evaluator, log } = fake();
  const values = createLocalValues(evaluator);
  assert.equal(values.id, 'ifcx-param@0.5.0');
  assert.deepEqual(await values.values(ask('a')), { status: 'ok', sourceHash: 'hash', properties: { Width: 2 }, derived: { half: 1 } });
  await values.values(ask('a'));
  assert.deepEqual(log, ['load 1 1']);
  await values.values(ask('a', { ...FILE }));
  await values.values(ask('b'));
  values.dispose();
  assert.deepEqual(log, ['load 1 1', 'free', 'load 1 1', 'free', 'load 1 1', 'free']);
});

test('ifcx-param#95 gives the reason of values without a result, with the text of a check', async () => {
  const answer = async (flexed: Partial<Flexed>) => {
    const values = createLocalValues(fake({ diagnostics: [], unsupported: [], derived: {}, ...flexed }).evaluator);
    try {
      return await values.values(ask(DEFINITION));
    } finally {
      values.dispose();
    }
  };
  assert.deepEqual(await answer({ diagnostics: [{ message: 'check failed', diagnostic: { check: '#/checks/narrow' } }] }), { status: 'failed', message: 'check failed: Too narrow', code: 'check' });
  assert.deepEqual(await answer({ unsupported: [{ message: 'not known', diagnostic: { code: 'op' } }] }), { status: 'failed', message: 'not known', code: 'op' });
  assert.deepEqual(await answer({ pending: [{ message: 'too much work' }] }), { status: 'pending', message: 'too much work' });
});

test('ifcx-param#95 gives the canonical form of a definition, or why it has none', async () => {
  const { evaluator, log } = fake();
  const values = createLocalValues(evaluator);
  assert.deepEqual(await values.canonical({ id: 'x' }, FILE), { status: 'ok', json: 'canonical {"id":"x"}' });
  assert.deepEqual(log, ['load 1 1', 'free']);
  assert.deepEqual(await values.canonical({ id: 'broken' }, FILE), { status: 'failed', message: 'no class', code: 'missing' });
  assert.equal((await values.canonical('text', FILE)).status, 'failed');
});

function request(file = FILE): Parameters<Evaluator['evaluate']>[0] {
  const node = { path: 'instance', attributes: new Map(), children: new Map() };
  return {
    file, nodesJson: '{}', definitionJson: '{}', definitionDigest: 'sha256-x', valuesJson: '{}', profile: ['Body'],
    occurrence: { expressId: 1, node, scene: new Map([[node.path, node]]) },
  };
}

test('ifcx-param#95 release closes both handles once and refuses late calls for that file', async () => {
  const { evaluator, log } = fake();
  class Kernel {
    constructor(documents: string[], meshes: string[]) { log.push(`open ${documents.length} ${meshes.length}`); }
    evaluate(digest: string, path: string, nodes: string, profile: string[]) {
      assert.deepEqual([digest, path, nodes, profile], ['sha256-x', 'instance', '{}', ['Body']]);
      return { status: 'evaluation-error' as const, message: 'Bad input', code: 'range', path: '#/inputs/width' };
    }
    free() { log.push('close'); }
  }
  const host = createLocalParamHost({ IfcxParamFile: Kernel }, evaluator);
  const next = { ...FILE };
  await host.values(ask('a'));
  assert.deepEqual(await host.evaluator.evaluate(request()), {
    status: 'failed', message: 'Bad input (#/inputs/width)', code: 'range',
  });
  await host.evaluator.evaluate(request());
  await host.evaluator.evaluate(request(next));
  host.evaluator.release?.(FILE);
  host.evaluator.release?.(FILE);
  assert.deepEqual(log, ['load 1 1', 'open 1 1', 'open 1 1', 'free', 'close']);
  await assert.rejects(host.evaluator.evaluate(request()), /released/);
  await assert.rejects(host.values(ask('a')), /released/);
  await assert.rejects(host.canonical!({}, FILE), /released/);
  await host.values(ask('a', next));
  await host.evaluator.evaluate(request(next));
  host.dispose();
  host.dispose();
  await assert.rejects(host.values(ask('a', next)), /disposed/);
  await assert.rejects(host.evaluator.evaluate(request({ ...FILE })), /disposed/);
  await assert.rejects(host.canonical!({}, next), /disposed/);
  assert.deepEqual(log, ['load 1 1', 'open 1 1', 'open 1 1', 'free', 'close', 'load 1 1', 'free', 'close']);
});

test('ifcx-param#95 exceptional reads free the document without leaving a reusable handle', async () => {
  const freed: number[] = [];
  let opened = 0;
  const values = createLocalValues({
    version: () => '0.5.0',
    load() {
      const id = ++opened;
      return { ok: true, document: {
        get canonical(): string { throw new Error('cannot serialize'); },
        flex() { throw new Error('cannot flex'); },
        free() { freed.push(id); },
      } };
    },
  });
  await assert.rejects(values.canonical({}, FILE), /cannot serialize/);
  await assert.rejects(values.values(ask('a')), /cannot flex/);
  await assert.rejects(values.values(ask('a')), /cannot flex/);
  values.dispose();
  assert.deepEqual(freed, [1, 2, 3]);
});

test('ifcx-param#95 a failed kernel constructor also retires the matching values file', async () => {
  const { log, evaluator } = fake();
  class Broken {
    constructor() { throw new Error('open failed'); }
    evaluate(): never { throw new Error('unreachable'); }
    free(): never { throw new Error('unreachable'); }
  }
  const host = createLocalParamHost({ IfcxParamFile: Broken }, evaluator);
  await host.values(ask('a'));
  await assert.rejects(host.evaluator.evaluate(request()), /open failed/);
  await assert.rejects(host.evaluator.evaluate(request()), /released/);
  assert.deepEqual(log, ['load 1 1', 'free']);
  host.dispose();
});

test('ifcx-param#95 a kernel trap closes its file and a failed destructor cannot strand the next one', async () => {
  const closed: string[] = [];
  class Kernel {
    constructor(private readonly docs: string[]) {}
    evaluate() {
      if (this.docs[0] === 'trap') throw new WebAssembly.RuntimeError('trap');
      return { status: 'pending' as const, path: '#', message: 'fuel' };
    }
    free() {
      closed.push(this.docs[0]);
      if (this.docs[0] === 'bad') throw new Error('cannot free');
    }
  }
  const host = createLocalParamHost({ IfcxParamFile: Kernel } satisfies LocalKernel, fake().evaluator);
  const trapped = request({ documents: ['trap'], meshes: [] });
  await assert.rejects(host.evaluator.evaluate(trapped), /trap/);
  await assert.rejects(host.evaluator.evaluate(trapped), /released/);
  for (const name of ['bad', 'last']) {
    await host.evaluator.evaluate(request({ documents: [name], meshes: [] }));
  }
  assert.throws(() => host.dispose(), AggregateError);
  host.dispose();
  assert.deepEqual(closed, ['trap', 'bad', 'last']);
});

test('ifcx-param#95 refuses a version mismatch before loading any document', () => {
  const { evaluator, log } = fake();
  assert.throws(() => createLocalValues({ ...evaluator, version: () => '0.4.0' }), /Expected ifcx-param 0\.5\.0/);
  assert.deepEqual(log, []);
});

test('ifcx-param#95 the pinned evaluator reads the copper elbow package and validates its angle', async () => {
  const wasm = createRequire(import.meta.url).resolve('ifcx-param/wasm');
  param.initSync(new Uint8Array(readFileSync(wasm)));
  const fixture = new URL('../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url);
  const { data } = JSON.parse(readFileSync(fixture, 'utf8')) as { data: { attributes?: Record<string, unknown> }[] };
  const documents = data.map(node => node.attributes?.['ifcxparam::definition']).filter((v): v is string => typeof v === 'string');
  const definition = documents.find(text => JSON.parse(text).id === 'example.org/pipe/copper-elbow');
  assert.ok(definition);
  const file = { documents, meshes: [] };
  const values = createLocalValues(param);
  try {
    const canonical = await values.canonical(JSON.parse(definition), file);
    assert.deepEqual(canonical, { status: 'ok', json: definition });
    const result = await values.values(ask(definition, file));
    assert.equal(result.status, 'ok');
    assert.equal(result.properties['org.example::prop::NominalDiameter'], 0.025);
    const invalid = await values.values({ ...ask(definition, file), values: { angle: 99 } });
    assert.equal(invalid.status, 'failed');
    assert.equal(invalid.code, 'range');
    values.release(file);
    await assert.rejects(values.values(ask(definition, file)), /released/);
  } finally {
    values.dispose();
  }
});
