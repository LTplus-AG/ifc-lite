// SPDX-License-Identifier: MPL-2.0

import { byteView, indexStep, recordReferences, recordTokens, StepReadError } from './records.mjs';

export const EDIT_VALUE = '__ifc_lite_roundtrip_probe__';

// Split direct arguments and keep nested lists/selects intact.
function slots(tokens) {
  const result = [];
  let depth = 0;
  let start = 2;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 0 && (token === ',' || token === ')')) {
      result.push(tokens.slice(start, i));
      if (token === ')') break;
      start = i + 1;
    }
    if (token === '(') depth++;
    if (token === ')') depth--;
  }
  return result;
}

function ref(token) {
  return token?.startsWith('#') ? Number(token.slice(1)) : undefined;
}

// Exercise a real occurrence property, with one relation owner. Single-value
// IfcLabel keeps the edit type fixed and gives an unambiguous expected record.
// Multiple incoming references to the set or atom require copy-on-write, so
// this lane does not count such a target as a feasible one-record edit.
export function chooseProperty(model) {
  const candidates = new Map();
  for (const [id, span] of model.records) {
    if (!/^\s*IFCRELDEFINESBYPROPERTIES\b/i.test(model.text.slice(span.body, span.body + 80))) continue;
    const [, , , , related, definition] = slots(recordTokens(model, span));
    const hostId = related?.length === 3 ? ref(related[1]) : undefined;
    const setId = ref(definition?.[0]);
    const set = model.records.get(setId);
    if (!hostId || !set || definition.length !== 1) continue;
    const setTokens = recordTokens(model, set);
    if (setTokens[0] !== 'IFCPROPERTYSET') continue;
    const [, , setName, , properties] = slots(setTokens);
    const psetName = simpleString(setName);
    if (!psetName || !properties) continue;
    for (const propId of properties.map(ref).filter((value) => value !== undefined)) {
      if (candidates.has(propId)) continue;
      const prop = model.records.get(propId);
      if (!prop) continue;
      const tokens = recordTokens(model, prop);
      if (tokens[0] !== 'IFCPROPERTYSINGLEVALUE') continue;
      const [name, , value] = slots(tokens);
      const propName = simpleString(name);
      if (!propName || value?.length !== 4 || value[0] !== 'IFCLABEL' || value[2] === `'${EDIT_VALUE}'`) continue;
      candidates.set(propId, { id, hostId, setId, propId, propName, psetName, tokens });
    }
    // Sample a bounded pool and choose its first privately-owned member.
    if (candidates.size >= 32) break;
  }
  if (candidates.size === 0) return undefined;
  const watched = new Map([...candidates.values()].flatMap(({ setId, propId }) => [[setId, 0], [propId, 0]]));
  for (const span of model.records.values()) {
    const line = model.text.slice(span.body, span.end);
    for (const id of recordReferences(line)) {
      if (watched.has(id)) watched.set(id, watched.get(id) + 1);
    }
  }
  return [...candidates.values()].find(({ setId, propId }) => watched.get(setId) === 1 && watched.get(propId) === 1);
}

function simpleString(slot) {
  const value = slot?.length === 1 ? slot[0] : '';
  return /^'[ A-Za-z0-9_.:-]+'$/.test(value) ? value.slice(1, -1) : undefined;
}

function prefixWithoutTimestamp(model, end) {
  if (!model.timestamp) return model.text.slice(0, end);
  const [from, to] = model.timestamp;
  return model.text.slice(0, from) + "'<timestamp>'" + model.text.slice(to, end);
}

export function comparePropertyEdit(before, output, target) {
  let after;
  try {
    after = indexStep(byteView(output));
  } catch (error) {
    if (!(error instanceof StepReadError)) throw error;
    return { status: 'inconclusive', cause: 'edited STEP cannot be framed', detail: error.message };
  }
  const source = before.records.get(target.propId);
  const edited = after.records.get(target.propId);
  if (!edited || before.records.size !== after.records.size) {
    return { status: 'fail', cause: 'property edit removed or added records' };
  }
  const tokens = recordTokens(after, edited);
  const oldValue = slots(target.tokens)[2][2];
  const valueIndex = target.tokens.indexOf(oldValue, target.tokens.indexOf('IFCLABEL') + 1);
  const expectedValue = `'${EDIT_VALUE}'`;
  const expected = target.tokens.with(valueIndex, expectedValue);
  if (tokens.length !== expected.length || tokens.some((token, i) => token !== expected[i])) {
    return { status: 'fail', cause: 'property value or neighboring attribute incorrect' };
  }
  const spans = [];
  recordTokens(before, source, spans);
  const [start, end] = spans[valueIndex];
  const expectedRecord = before.text.slice(source.start, source.body + start)
    + expectedValue + before.text.slice(source.body + end, source.end);
  if (after.text.slice(edited.start, edited.end) !== expectedRecord) {
    return { status: 'fail', cause: 'bytes beside the edited value changed within its record' };
  }
  if (
    prefixWithoutTimestamp(before, source.start) !== prefixWithoutTimestamp(after, edited.start)
    || before.text.slice(source.end) !== after.text.slice(edited.end)
  ) {
    return { status: 'fail', cause: 'bytes outside the edited property changed' };
  }
  return { status: 'pass', id: target.propId };
}
