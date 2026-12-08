// SPDX-License-Identifier: MPL-2.0

const ISO_TIMESTAMP = /^'(\d{4})(-?)(\d{2})\2(\d{2})T(\d{2})(:?)(\d{2})\6(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):?(\d{2}))?'$/;
const IDENT = /^!?[A-Z_][A-Z_0-9]*$/;
function isIsoTimestamp(token) {
  const m = ISO_TIMESTAMP.exec(token);
  if (!m) return false;
  const [, y, , mo, d, h, , mi, s, oh, om] = m.map((v) => (v === undefined ? undefined : Number(v)));
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59 || (oh !== undefined && (oh > 23 || om > 59))) return false;
  const maxDay = mo === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28)
    : (mo === 4 || mo === 6 || mo === 9 || mo === 11 ? 30 : 31);
  return d >= 1 && d <= maxDay;
}
function isAtom(t) {
  return t !== undefined && (t === '$' || t === '*' || t[0] === "'" || t[0] === '"'
    || t[0] === '#' || t[0] === '.' || t.startsWith('I:') || t.startsWith('R:'));
}
function assertRecordShape(tokens, at, allowComplex) {
  const fail = () => { throw new StepReadError(`Malformed STEP record at byte ${at}`); };
  let i = 0, depth = 0;
  function parseParam() {
    if (++depth > 256) fail();
    const t = tokens[i];
    if (isAtom(t)) i++;
    else if (t === '(') parseList();
    else if (t !== undefined && IDENT.test(t) && tokens[i + 1] === '(') {
      i += 2; parseParam(); if (tokens[i++] !== ')') fail();
    } else fail();
    depth--;
  }
  function parseList() {
    if (tokens[i++] !== '(') fail();
    if (tokens[i] === ')') { i++; return; }
    for (;;) {
      parseParam();
      if (tokens[i] === ',') i++;
      else if (tokens[i] === ')') { i++; return; }
      else fail();
    }
  }
  function parseSimple() { if (!IDENT.test(tokens[i] ?? '')) fail(); i++; parseList(); }
  if (allowComplex && tokens[0] === '(') {
    if (tokens[(i = 1)] === ')') fail();
    while (tokens[i] !== ')' && i < tokens.length) parseSimple();
    if (tokens[i++] !== ')') fail();
  } else parseSimple();
  if (tokens[i] !== ';' || i !== tokens.length - 1) fail();
  return tokens;
}

export function byteView(bytes) { return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'); }
export class StepReadError extends Error {}

// Scan to a semicolon outside strings, binary literals and comments.
export function indexStep(text) {
  const trivia = /(?:[ \t\r\n\f\v]+|\/\*[^]*?\*\/)+/y;
  const piece = /'|"[^"]*"|\/\*[^]*?\*\/|[^'"/;]+|;/y;
  const prefix = /#([0-9]+)(?:[ \t\r\n\f\v]+|\/\*[^]*?\*\/)*=/y;
  let offset = text.startsWith('\xEF\xBB\xBF') ? 3 : 0;
  function skipTrivia() { trivia.lastIndex = offset; if (trivia.test(text)) offset = trivia.lastIndex; }
  function statement() {
    skipTrivia();
    const start = offset;
    piece.lastIndex = offset;
    for (let match; (match = piece.exec(text));) {
      if (match[0] === "'") piece.lastIndex = stringEnd(text, match.index);
      if (match[0] === ';') { offset = piece.lastIndex; return [start, offset]; }
    }
    throw new StepReadError(`Unframed STEP statement at byte ${start}`);
  }
  function readWord(expected) {
    const [start, end] = statement();
    const parts = text.slice(start, end).replace(/\/\*[^]*?\*\//g, ' ').trim().split(/[ \t\r\n\f\v]+/);
    if (parts.join('').toUpperCase() !== expected || parts.length > 2 || (parts.length === 2 && parts[1] !== ';')) {
      throw new StepReadError(`Expected ${expected} at byte ${start}`);
    }
  }
  readWord('ISO-10303-21;');
  readWord('HEADER;');
  const headers = [];
  let schema, timestamp, timestampIso = false;
  for (;;) {
    const [start, end] = statement();
    const spans = [];
    const tokens = tokenize(text.slice(start, end), spans);
    if (tokens.length === 2 && tokens[0] === 'ENDSEC' && tokens[1] === ';') break;
    assertRecordShape(tokens, start, false);
    if (tokens[0] === 'FILE_SCHEMA') {
      if (schema !== undefined) throw new StepReadError('Repeated FILE_SCHEMA');
      schema = tokens.slice(1).join(' ');
    }
    // FILE_NAME timestamp is the second top-level argument. Record its span for
    // property-edit locality even if empty/non-ISO, but only mask valid ISO stamps in header comparison.
    if (tokens[0] === 'FILE_NAME' && tokens[1] === '(' && (tokens[2]?.startsWith("'") || tokens[2] === '$')
      && tokens[3] === ',' && tokens[4]?.startsWith("'")) {
      timestamp = spans[4].map((position) => start + position);
      if (isIsoTimestamp(tokens[4])) { timestampIso = true; tokens[4] = "'<timestamp>'"; }
    }
    headers.push(JSON.stringify(tokens));
  }
  if (schema === undefined) throw new StepReadError('Missing FILE_SCHEMA');
  readWord('DATA;');

  const records = new Map();
  const duplicateIds = new Set();
  while (true) {
    skipTrivia();
    if (text[offset] !== '#') break;
    const [start, end] = statement();
    prefix.lastIndex = start;
    const match = prefix.exec(text);
    if (!match) throw new StepReadError(`Unrecognized entity assignment at byte ${start}`);
    const id = readId(match[1]);
    if (records.has(id)) duplicateIds.add(id);
    records.set(id, { start, body: prefix.lastIndex, end });
  }
  readWord('ENDSEC;');
  readWord('END-ISO-10303-21;');
  skipTrivia();
  if (offset !== text.length) throw new StepReadError(`Trailing content at byte ${offset}`);
  return { text, schema, headers, timestamp, timestampIso, records, duplicateIds };
}

function readId(digits) {
  const id = Number(digits);
  if (!Number.isSafeInteger(id) || id <= 0) throw new StepReadError(`Invalid entity ID ${digits}`);
  return id;
}

function stringEnd(text, open) {
  for (let quote = text.indexOf("'", open + 1); quote !== -1; quote = text.indexOf("'", quote + 1)) {
    if (text.slice(quote - 3, quote) === '\\S\\') continue;
    if (text[quote + 1] === "'") quote++;
    else return quote + 1;
  }
  throw new StepReadError(`Unterminated string at byte ${open}`);
}

export function tokenize(text, spans) {
  const token = /(?:[ \t\r\n\f\v]+|\/\*[^]*?\*\/)+|'|"[0-3][0-9A-Fa-f]*"|#[0-9]+|\.[A-Za-z_][A-Za-z_0-9]*\.|[+-]?[0-9]+(?:\.[0-9]*(?:[Ee][+-]?[0-9]+)?)?|!?[A-Za-z_][A-Za-z_0-9]*|[(),;*$]/y;
  const tokens = [];
  for (let offset = 0; offset < text.length;) {
    const match = token.exec(text);
    if (!match) throw new StepReadError(`Unrecognized token at record byte ${offset}`);
    offset = token.lastIndex;
    const value = match[0] === "'" ? text.slice(match.index, stringEnd(text, match.index)) : match[0];
    if (match[0] === "'") offset = token.lastIndex = match.index + value.length;
    if (/^[ \t\r\n\f\v/]/.test(value)) continue;
    spans?.push([offset - value.length, offset]);
    tokens.push(normalizeToken(value));
  }
  return tokens;
}

function normalizeToken(value) {
  if (value[0] === '"') return value.toUpperCase();
  if (value[0] === '#') return `#${readId(value.slice(1))}`;
  if (/^[+\-0-9]/.test(value)) return decimal(value);
  if (/^[.!A-Za-z_]/.test(value)) return value.toUpperCase();
  return value;
}

// Zero numeric tolerance. Compare exact decimal values, without a float
// conversion, and keep INTEGER and REAL distinct for EXPRESS selects.
function decimal(value) {
  const [mantissa, exponent = '0'] = value.toUpperCase().split('E');
  const [whole, fraction] = mantissa.replace(/^[+-]/, '').split('.');
  const digits = (whole + (fraction ?? '')).replace(/^0+/, '');
  const kind = fraction === undefined ? 'I' : 'R';
  if (digits.length === 0) return kind === 'R' && mantissa.startsWith('-') ? 'R:-0' : `${kind}:0`;
  const significant = digits.replace(/0+$/, '');
  const power = BigInt(exponent) + BigInt(digits.length - significant.length - (fraction?.length ?? 0));
  const sign = mantissa.startsWith('-') ? '-' : '';
  return `${kind}:${sign}${significant}e${power}`;
}

export function recordTokens(model, span, tokenSpans) {
  return assertRecordShape(tokenize(model.text.slice(span.body, span.end), tokenSpans), span.start, true);
}

// Only references in source records count. A quote as the operand of a
// PAGE directive is part of that literal, including in the references scan.
export function* recordReferences(text) {
  const ref = /'|"[^"]*"|\/\*[^]*?\*\/|#([0-9]+)/g;
  for (let match; (match = ref.exec(text));) {
    if (match[0] === "'") ref.lastIndex = stringEnd(text, match.index);
    if (match[1]) yield readId(match[1]);
  }
}
