/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import './setup-dom.js';
import looseAssert from 'node:assert';
import assert from 'node:assert/strict';
import { test } from 'node:test';

type Compare = (actual: unknown, expected: unknown, message?: string | Error) => void;

function failure(run: () => void): InstanceType<typeof looseAssert.AssertionError> {
  try { run(); } catch (error) { return error as InstanceType<typeof looseAssert.AssertionError>; }
  throw new Error('the assertion passed');
}

function button(): HTMLElement {
  const element = document.createElement('button');
  element.setAttribute('data-testid', 'save');
  element.append('Save');
  return element;
}

const equals: Record<string, Compare> = {
  'assert.equal': looseAssert.equal,
  'assert.strictEqual': looseAssert.strictEqual,
  'strict assert.equal': assert.equal,
  'strict assert.strictEqual': assert.strictEqual,
};

for (const [name, equal] of Object.entries(equals)) {
  test(`${name} names the DOM node by its opening tag when it fails`, () => {
    for (const [actual, expected] of [[button(), null], [null, button()], [button(), button()]]) {
      const error = failure(() => equal(actual, expected));
      assert.ok(error instanceof looseAssert.AssertionError);
      assert.equal(error.code, 'ERR_ASSERTION');
      assert.ok(error.message.includes('<button data-testid="save">'), error.message);
      assert.ok(error.message.length < 200, `the message has ${error.message.length} characters`);
      // The test runner prints these two as well.
      for (const side of [error.actual, error.expected]) assert.equal(typeof side, 'string');
    }
  });
}

test('a failed notEqual on a DOM node is short as well', () => {
  const element = button();
  for (const notEqual of [looseAssert.notEqual, looseAssert.notStrictEqual, assert.notEqual, assert.notStrictEqual] as Compare[]) {
    const error = failure(() => notEqual(element, element));
    assert.equal(error.message.length < 200, true);
    assert.equal(typeof error.actual, 'string');
  }
});

test('lists of DOM nodes are short in every deep comparison', () => {
  for (const deepEqual of [looseAssert.deepEqual, looseAssert.deepStrictEqual, assert.deepEqual, assert.deepStrictEqual] as Compare[]) {
    const error = failure(() => deepEqual([button()], []));
    assert.ok(error.message.includes('[<button data-testid="save">] (1)'), error.message);
    assert.equal(typeof error.actual, 'string');
    deepEqual([], []);
  }
});

test('a failed ok without a message names the value and does not quote the call', () => {
  for (const ok of [looseAssert.ok, assert.ok] as Array<(value: unknown, message?: string) => void>) {
    const error = failure(() => ok(null));
    assert.equal(error.message, 'The expression evaluated to a falsy value: null');
    assert.equal(error.code, 'ERR_ASSERTION');
    assert.equal(failure(() => ok(null, 'own')).message, 'own');
    ok(1);
  }
});

test('the caller\'s own message and error are kept', () => {
  assert.equal(failure(() => assert.equal(button(), null, 'the button is gone')).message, 'the button is gone');
  const own = new RangeError('own');
  assert.equal(failure(() => assert.equal(button(), null, own)), own);
});

test('text nodes, long attributes and passing comparisons', () => {
  assert.match(failure(() => assert.equal(document.createTextNode('hi'), null)).message, /#text "hi"/);
  const long = button();
  long.setAttribute('class', 'x'.repeat(5000));
  assert.ok(failure(() => assert.equal(long, null)).message.length < 300);
  const element = button();
  assert.equal(element, element);
  assert.notEqual(element, null);
  looseAssert.equal(null, undefined);
});

test('a comparison without DOM nodes keeps the message of Node', () => {
  assert.match(failure(() => assert.equal(1, 2)).message, /Expected values to be strictly equal:\s+1 !== 2/);
});
