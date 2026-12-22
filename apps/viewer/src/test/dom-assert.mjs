/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A failed `assert.equal(element, null)` fails at once, with a short message.
 *
 * Node builds the message of a failed assertion by printing both values in
 * full, and the test runner prints them again from the error. An element leads
 * to its document, its window and React's whole tree, so one failed assertion
 * could keep a test file busy until its 120 s timeout or use up its memory. The
 * report then named the timeout or the crash and not the assertion.
 *
 * Only a failed comparison with a DOM node on either side changes: the error
 * names the node by its opening tag. Everything else goes to Node's own assert.
 * Loaded from `vite-module-hooks.mjs`, which the viewer `test` script puts on
 * every test process's `--import`.
 */

import assert from 'node:assert';

const MAX_LENGTH = 200;

function isDomNode(value) {
  return typeof value === 'object' && value !== null
    && typeof value.nodeType === 'number' && typeof value.nodeName === 'string';
}

/** The node's opening tag, or its kind and text. Never visits another node. */
function describe(value) {
  if (!isDomNode(value)) return typeof value === 'object' && value !== null ? Object.prototype.toString.call(value) : String(value);
  const attributes = [...(value.attributes ?? [])].map(({ name, value: text }) => ` ${name}="${text}"`).join('');
  const text = value.nodeType === 1 ? `<${value.nodeName.toLowerCase()}${attributes}>`
    : `${value.nodeName} ${JSON.stringify(value.nodeValue)}`;
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

function guard(target, name, operator, holds) {
  const original = target[name];
  target[name] = function domSafe(...args) {
    const [actual, expected, message] = args;
    if (args.length < 2 || !(isDomNode(actual) || isDomNode(expected)) || holds(actual, expected)) {
      return original.apply(this, args);
    }
    if (message instanceof Error) throw message;
    const [left, right] = [describe(actual), describe(expected)];
    // The runner prints `actual` and `expected` too, so the error holds the descriptions.
    throw new assert.AssertionError({
      message: message ?? `${left} ${operator} ${right}`, actual: left, expected: right, operator: name, stackStartFn: domSafe,
    });
  };
}

guard(assert, 'equal', '!=', (a, b) => a == b);
guard(assert, 'notEqual', '==', (a, b) => a != b);
// `assert.strict` holds its own copies of the strict functions, also under the loose names.
for (const [target, equal, notEqual] of [
  [assert, 'strictEqual', 'notStrictEqual'],
  [assert.strict, 'strictEqual', 'notStrictEqual'],
  [assert.strict, 'equal', 'notEqual'],
]) {
  guard(target, equal, '!==', Object.is);
  guard(target, notEqual, '===', (a, b) => !Object.is(a, b));
}
