/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { before, it } from 'node:test';
import * as evaluator from 'ifcx-param';
import { CABINET } from './__tests__/cabinet.js';
import { openValuesChecker } from './values-check.js';

before(() => evaluator.initSync(readFileSync(createRequire(import.meta.url).resolve('ifcx-param/wasm'))));

const open = (definition: string) => openValuesChecker(evaluator, { definition, documents: [definition], meshes: [] });

it('ifcx-param#95 reports the input a value is wrong at, failed checks and what is hidden, on the real evaluator', (t) => {
  const checker = open(CABINET);
  t.after(() => checker.free());
  const clean = { problems: [], failedChecks: [], hidden: [], disabled: [] };
  assert.deepEqual(checker.check({}), clean);
  assert.deepEqual(checker.check({ width: 0.9, depth: 0.4, shelves: 3, door: true, doorKind: 'glass', gap: 0.01 }), clean);
  const problem = (values: Parameters<typeof checker.check>[0]) => checker.check(values).problems.map(({ code, input }) => [code, input]);
  assert.deepEqual(problem({ width: 0.62 }), [['step', 'width']]);
  assert.deepEqual(problem({ width: 1.5 }), [['range', 'width']]);
  assert.deepEqual(problem({ doorKind: 'steel' }), [['enumMember', 'doorKind']]);
  assert.deepEqual(checker.check({ width: 0.3, shelves: 5 }).failedChecks, ['shelfSpace']);
  assert.deepEqual(checker.check({ width: 1.2 }).failedChecks, ['wide']);
  const bare = checker.check({ door: false, shelves: 0 });
  assert.deepEqual([bare.hidden, bare.disabled, bare.problems], [['doorKind'], ['gap'], []]);
});

it('ifcx-param#95 a definition that does not load is an error, not an empty report', () => {
  assert.throws(() => open(CABINET.replace('ifcx-param/1.0', 'ifcx-param/9.0')));
});

const pending = [{ diagnostic: { path: '#/derived' }, message: 'watchdog' }];
const cabinet = { definition: CABINET, documents: [CABINET], meshes: [] };

it('ifcx-param#95 a stopped definition or UI load returns a report and releases any open document', (t) => {
  for (const stopAt of ['definition', 'expressions']) {
    let freed = 0;
    const checker = openValuesChecker({
      load(json, documents, options) {
        if (stopAt === 'definition' || json !== CABINET) return { ok: false, diagnostics: [], unsupported: [], pending };
        const loaded = evaluator.load(json, documents, options);
        assert.ok(loaded.ok);
        const release = loaded.document.free.bind(loaded.document);
        t.mock.method(loaded.document, 'free', () => { freed++; release(); });
        return loaded;
      },
    }, cabinet);
    assert.deepEqual(checker.check({}), { problems: [], failedChecks: [], hidden: [], disabled: [], pending: 'watchdog' });
    checker.free();
    assert.equal(freed, stopAt === 'definition' ? 0 : 1);
  }
});

it('ifcx-param#95 the UI watchdog stops an otherwise valid value check', (t) => {
  const checker = openValuesChecker({
    load(json, documents, options) {
      const loaded = evaluator.load(json, documents, options);
      if (loaded.ok && json !== CABINET) t.mock.method(loaded.document, 'flex', () => ({ pending }));
      return loaded;
    },
  }, cabinet);
  t.after(() => checker.free());
  assert.equal(checker.check({ width: 0.9 }).pending, 'watchdog');
});
