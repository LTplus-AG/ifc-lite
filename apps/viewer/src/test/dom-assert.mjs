/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A failed assertion on a DOM node fails at once, with a short message.
 *
 * Node builds the message of a failed assertion by printing both values in
 * full, and the test runner prints them again from the error. An element leads
 * to its document, its window and React's whole tree, so one failed
 * `assert.equal(element, null)` could keep a test file busy until its 120 s
 * timeout or use up its memory. `assert.ok(value)` without a message reads the
 * test file again to quote the call, which takes minutes in a long file. The
 * report then named the timeout or the crash and not the assertion.
 *
 * Node still decides whether an assertion holds. Only the text of a failure
 * changes, for a DOM node, a list of them, and `assert.ok` without a message.
 * Loaded from `vite-module-hooks.mjs`, which the viewer `test` script puts on
 * every test process's `--import`.
 */

import assert from 'node:assert';

const MAX_LENGTH = 200;

function isDomNode(value) {
  return typeof value === 'object' && value !== null
    && typeof value.nodeType === 'number' && typeof value.nodeName === 'string';
}

const holdsDomNode = (value) => isDomNode(value) || (Array.isArray(value) && value.some(isDomNode));

const shorten = (text) => (text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text);

/** A node's opening tag, or its kind and text. Never visits another node. */
function describe(value) {
  if (Array.isArray(value)) return shorten(`[${value.slice(0, 5).map(describe).join(', ')}] (${value.length})`);
  if (!isDomNode(value)) return typeof value === 'object' && value !== null ? Object.prototype.toString.call(value) : String(value);
  if (value.nodeType !== 1) return shorten(`${value.nodeName} ${JSON.stringify(value.nodeValue)}`);
  const attributes = [...value.attributes].map(({ name, value: text }) => ` ${name}="${text}"`).join('');
  return shorten(`<${value.nodeName.toLowerCase()}${attributes}>`);
}

function guardComparison(target, name) {
  const original = target[name];
  target[name] = function domSafe(...args) {
    const [actual, expected, message] = args;
    if (args.length < 2 || !(holdsDomNode(actual) || holdsDomNode(expected))) return original.apply(this, args);
    // Node throws a message that is an error as it is, without printing the values.
    const failed = message instanceof Error ? message : new Error(name);
    try {
      return original.call(this, actual, expected, failed);
    } catch (error) {
      if (error !== failed || failed === message) throw error;
      const [left, right] = [describe(actual), describe(expected)];
      // The runner prints `actual` and `expected` too, so the error holds the descriptions.
      throw new assert.AssertionError({
        message: message ?? `${name} failed: ${left} and ${right}`, actual: left, expected: right, operator: name, stackStartFn: domSafe,
      });
    }
  };
}

function guardOk(target) {
  const original = target.ok;
  target.ok = function quickOk(...args) {
    const [value, message] = args;
    if (value || args.length === 0 || message != null) return original.apply(this, args);
    throw new assert.AssertionError({
      message: `The expression evaluated to a falsy value: ${describe(value)}`, actual: value, expected: true, operator: '==', stackStartFn: quickOk,
    });
  };
}

// `assert.strict` holds its own copies of the functions, also under the loose names.
for (const target of [assert, assert.strict]) {
  for (const name of [
    'equal', 'notEqual', 'strictEqual', 'notStrictEqual',
    'deepEqual', 'notDeepEqual', 'deepStrictEqual', 'notDeepStrictEqual',
  ]) guardComparison(target, name);
  guardOk(target);
}
