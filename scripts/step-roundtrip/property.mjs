// SPDX-License-Identifier: MPL-2.0

import { byteView, indexStep, recordTokens, StepReadError } from './records.mjs';

export const EDIT_VALUE = '__ifc_lite_roundtrip_probe__';

// Type-preserving edits, by the declared IfcValue member. Strings take the
// marker value and booleans flip, so the expected token is never ambiguous.
// `valueType` names the @ifc-lite/data PropertyValueType member.
const STRING_EDIT = { value: EDIT_VALUE, token: `'${EDIT_VALUE}'` };
const EDITS = {
  IFCLABEL: { ...STRING_EDIT, valueType: 'Label' },
  IFCTEXT: { ...STRING_EDIT, valueType: 'Text' },
  IFCIDENTIFIER: { ...STRING_EDIT, valueType: 'Identifier' },
  IFCBOOLEAN: { valueType: 'Boolean', flip: { '.T.': false, '.F.': true } },
};

function editFor(value) {
  const edit = EDITS[value?.[0]];
  if (!edit || value.length !== 4) return undefined;
  if (edit.flip) {
    const next = edit.flip[value[2]];
    return next === undefined ? undefined : { valueType: edit.valueType, value: next, token: next ? '.T.' : '.F.' };
  }
  return value[2] === edit.token ? undefined : edit;
}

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

const RECORD_HEAD = /(?:[ \t\r\n\f\v]+|\/\*[^]*?\*\/)*([A-Za-z_][A-Za-z_0-9]*)/y;
function recordType(model, span) {
  RECORD_HEAD.lastIndex = span.body;
  const match = RECORD_HEAD.exec(model.text);
  return match && RECORD_HEAD.lastIndex <= span.end ? match[1].toUpperCase() : '';
}

// Exercise a real occurrence property, with one relation owner. A single
// string or boolean value keeps the edit type fixed and gives an unambiguous
// expected record; IfcLabel is preferred, then the order of EDITS.
// Files without any such property are not applicable rather than failures.
// Multiple incoming references to the set or atom require copy-on-write, so
// this lane does not count such a target as a feasible one-record edit.
export function chooseProperties(model, decodeString) {
  const refCounts = new Map();
  for (const [id, span] of model.records) {
    const type = recordType(model, span);
    if (type === 'IFCPROPERTYSET' || type === 'IFCPROPERTYSINGLEVALUE') refCounts.set(id, 0);
  }
  if (refCounts.size === 0) return [];
  // Match step-source-property.ts's conservative raw #N occurrence scan so
  // string/comment mentions of an id do not produce false probe failures.
  for (const match of model.text.matchAll(/#([0-9]+)/g)) {
    const id = Number(match[1]);
    if (refCounts.has(id)) refCounts.set(id, refCounts.get(id) + 1);
  }

  const candidates = new Map();
  const perSet = new Map();
  for (const [id, span] of model.records) {
    if (recordType(model, span) !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const [, , , , related, definition] = slots(recordTokens(model, span));
    const hostId = related?.length === 3 ? ref(related[1]) : undefined;
    const setId = ref(definition?.[0]);
    const set = model.records.get(setId);
    if (!hostId || !set || definition.length !== 1 || refCounts.get(setId) !== 2) continue;
    const setTokens = recordTokens(model, set);
    if (setTokens[0] !== 'IFCPROPERTYSET') continue;
    const [, , setName, , properties] = slots(setTokens);
    const psetName = decodeName(setName, decodeString);
    if (!psetName || !properties) continue;
    const setKey = `${hostId}:${psetName}`;
    for (const propId of properties.map(ref).filter((value) => value !== undefined)) {
      if (candidates.has(propId) || refCounts.get(propId) !== 2) continue;
      if ((perSet.get(setKey) ?? 0) >= 2) break;
      const prop = model.records.get(propId);
      if (!prop) continue;
      const tokens = recordTokens(model, prop);
      if (tokens[0] !== 'IFCPROPERTYSINGLEVALUE') continue;
      const [name, , value] = slots(tokens);
      const propName = decodeName(name, decodeString);
      const edit = editFor(value);
      if (!propName || !edit) continue;
      candidates.set(propId, { id, hostId, setId, propId, propName, psetName, tokens, edit, valueToken: value[0] });
      perSet.set(setKey, (perSet.get(setKey) ?? 0) + 1);
    }
    // Sample a bounded pool of verified-private candidates across distinct sets.
    if (candidates.size >= 32) break;
  }
  const order = Object.keys(EDITS);
  return [...candidates.values()].sort((a, b) => order.indexOf(a.valueToken) - order.indexOf(b.valueToken));
}

export function chooseProperty(model, decodeString) {
  return chooseProperties(model, decodeString)[0];
}

function decodeName(slot, decodeString) {
  const value = slot?.length === 1 ? slot[0] : '';
  if (!value.startsWith("'") || !value.endsWith("'") || value.length < 3) return undefined;
  const inner = Buffer.from(value.slice(1, -1), 'latin1').toString('utf8').replace(/''/g, "'");
  if (decodeString) return decodeString(inner) || undefined;
  return /\\/.test(inner) ? undefined : inner;
}

function prefixWithoutTimestamp(model, end) {
  if (!model.timestamp) return model.text.slice(0, end);
  const [from, to] = model.timestamp;
  return model.text.slice(0, from) + "'<timestamp>'" + model.text.slice(to, end);
}

export function comparePropertyEdit(before, output, target, expectedTimeStamp) {
  let after, tokens;
  try { after = indexStep(byteView(output)); } catch (error) {
    if (!(error instanceof StepReadError)) throw error;
    return { status: 'inconclusive', cause: 'edited STEP cannot be framed', detail: error.message };
  }
  const source = before.records.get(target.propId);
  const edited = after.records.get(target.propId);
  if (!edited || before.records.size !== after.records.size) return { status: 'fail', cause: 'property edit removed or added records' };
  try { tokens = recordTokens(after, edited); } catch (error) {
    if (!(error instanceof StepReadError)) throw error;
    return { status: 'fail', cause: 'edited STEP record is malformed', detail: error.message };
  }
  const [nameSlot, descSlot] = slots(target.tokens);
  const valueIndex = 2 + nameSlot.length + 1 + descSlot.length + 1 + 2;
  const expectedValue = target.edit.token;
  const expected = target.tokens.with(valueIndex, expectedValue);
  if (tokens.length !== expected.length || tokens.some((token, i) => token !== expected[i])) return { status: 'fail', cause: 'property value or neighboring attribute incorrect' };
  const spans = [];
  recordTokens(before, source, spans);
  const [start, end] = spans[valueIndex];
  const expectedRecord = before.text.slice(source.start, source.body + start) + expectedValue + before.text.slice(source.body + end, source.end);
  if (after.text.slice(edited.start, edited.end) !== expectedRecord) return { status: 'fail', cause: 'bytes beside the edited value changed within its record' };
  const beforeTs = before.timestamp ? before.text.slice(before.timestamp[0], before.timestamp[1]) : undefined;
  const afterTs = after.timestamp ? after.text.slice(after.timestamp[0], after.timestamp[1]) : undefined;
  if (expectedTimeStamp !== undefined) {
    if (!after.timestampIso || afterTs !== `'${expectedTimeStamp}'`) return { status: 'fail', cause: 'FILE_NAME timestamp was not updated to expected value' };
  } else if (!after.timestampIso || (beforeTs && afterTs === beforeTs)) {
    return { status: 'fail', cause: 'FILE_NAME timestamp was not updated to an ISO timestamp' };
  }
  if (prefixWithoutTimestamp(before, source.start) !== prefixWithoutTimestamp(after, edited.start)
    || before.text.slice(source.end) !== after.text.slice(edited.end)) {
    return { status: 'fail', cause: 'bytes outside the edited property changed' };
  }
  return { status: 'pass', id: target.propId };
}
