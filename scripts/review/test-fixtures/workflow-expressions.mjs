/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GitHub Actions expressions, for tests that run a workflow instead of reading it.
 *
 * Covers what this repository's workflows use, and throws on anything else: an
 * expression this cannot evaluate must not quietly come out as "false".
 * https://docs.github.com/actions/reference/evaluate-expressions-in-workflows-and-actions
 */

const TOKEN = /\s*(?:'((?:[^']|'')*)'|(\d+(?:\.\d+)?)|(&&|\|\||==|!=|<=|>=|[!<>()[\],.*])|([A-Za-z_][\w-]*))/y;
const ROOTS = new Set(['github', 'env', 'vars', 'secrets', 'steps', 'needs', 'runner', 'matrix', 'inputs', 'job', 'strategy']);
const LITERALS = new Map([['true', true], ['false', false], ['null', null]]);

function tokenize(source) {
  const tokens = [];
  const text = source.trimEnd();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`Cannot read this workflow expression at ${at}: ${source}`);
    if (m[1] !== undefined) tokens.push({ kind: 'string', value: m[1].replaceAll("''", "'") });
    else if (m[2] !== undefined) tokens.push({ kind: 'number', value: Number(m[2]) });
    else if (m[3] !== undefined) tokens.push({ kind: 'op', value: m[3] });
    else tokens.push({ kind: 'name', value: m[4] });
  }
  return tokens;
}

const BINARY = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>=']];

/** @param {string} source the text inside `${{ }}`, or a whole `if:` */
function parseExpression(source) {
  const tokens = tokenize(source);
  let i = 0;
  const isOp = (...ops) => tokens[i]?.kind === 'op' && ops.some((op) => op === tokens[i].value);
  const expect = (op) => {
    if (!isOp(op)) throw new Error(`Expected \`${op}\` in workflow expression: ${source}`);
    i += 1;
  };

  function binary(level) {
    if (level === BINARY.length) return unary();
    let left = binary(level + 1);
    while (isOp(...BINARY[level])) {
      const op = tokens[i].value;
      i += 1;
      left = { type: 'binary', op, left, right: binary(level + 1) };
    }
    return left;
  }

  function unary() {
    if (isOp('!')) {
      i += 1;
      return { type: 'not', operand: unary() };
    }
    return postfix(primary());
  }

  function primary() {
    const token = tokens[i];
    if (!token) throw new Error(`Workflow expression ends too early: ${source}`);
    i += 1;
    if (token.kind === 'string' || token.kind === 'number') return { type: 'literal', value: token.value };
    if (token.kind === 'op' && token.value === '(') {
      const inner = binary(0);
      expect(')');
      return inner;
    }
    if (token.kind !== 'name') throw new Error(`Unexpected \`${token.value}\` in workflow expression: ${source}`);
    if (isOp('(')) {
      i += 1;
      const args = [];
      while (!isOp(')')) {
        args.push(binary(0));
        if (!isOp(')')) expect(',');
      }
      i += 1;
      return { type: 'call', name: token.value.toLowerCase(), args };
    }
    if (LITERALS.has(token.value)) return { type: 'literal', value: LITERALS.get(token.value) };
    if (!ROOTS.has(token.value)) throw new Error(`Unknown context \`${token.value}\` in workflow expression: ${source}`);
    return { type: 'root', name: token.value };
  }

  function postfix(start) {
    let node = start;
    while (isOp('.', '[')) {
      const dot = isOp('.');
      i += 1;
      if (dot) {
        node = { type: 'member', object: node, key: { type: 'literal', value: tokens[i].value } };
        i += 1;
      } else {
        node = { type: 'member', object: node, key: binary(0) };
        expect(']');
      }
    }
    return node;
  }

  const ast = binary(0);
  if (i !== tokens.length) throw new Error(`Trailing text in workflow expression: ${source}`);
  return ast;
}

const truthy = (v) => v !== null && v !== undefined && v !== false && v !== 0 && v !== '' && !Number.isNaN(v);
const toText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? 'Object' : String(v));
const toNumber = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v));

/** Strings compare without case; values of different types compare as numbers. */
function equal(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if (typeof a === typeof b && typeof a === 'object') return (a ?? null) === (b ?? null);
  return toNumber(a) === toNumber(b);
}

const COMPARE = {
  '==': equal,
  '!=': (a, b) => !equal(a, b),
  '<': (a, b) => toNumber(a) < toNumber(b),
  '<=': (a, b) => toNumber(a) <= toNumber(b),
  '>': (a, b) => toNumber(a) > toNumber(b),
  '>=': (a, b) => toNumber(a) >= toNumber(b),
};

function callFunction(name, args, context) {
  const status = context.status ?? 'success';
  switch (name) {
    case 'always': return true;
    case 'success': return status === 'success';
    case 'failure': return status === 'failure';
    case 'cancelled': return status === 'cancelled';
    case 'startswith': return toText(args[0]).toLowerCase().startsWith(toText(args[1]).toLowerCase());
    case 'endswith': return toText(args[0]).toLowerCase().endsWith(toText(args[1]).toLowerCase());
    case 'hashfiles': return context.hashFiles?.(...args) ?? '';
    default: throw new Error(`This runner does not implement the workflow function \`${name}\`.`);
  }
}

function evaluateNode(node, context) {
  switch (node.type) {
    case 'literal': return node.value;
    case 'root': return context[node.name] ?? null;
    case 'member': {
      const object = evaluateNode(node.object, context);
      const key = evaluateNode(node.key, context);
      return object !== null && typeof object === 'object' ? (object[key] ?? null) : null;
    }
    case 'not': return !truthy(evaluateNode(node.operand, context));
    case 'call': return callFunction(node.name, node.args.map((a) => evaluateNode(a, context)), context);
    case 'binary': {
      const left = evaluateNode(node.left, context);
      // `a && b` and `a || b` yield an operand, not a boolean: `x && 'a' || 'b'`.
      if (node.op === '&&') return truthy(left) ? evaluateNode(node.right, context) : left;
      if (node.op === '||') return truthy(left) ? left : evaluateNode(node.right, context);
      return COMPARE[node.op](left, evaluateNode(node.right, context));
    }
    default: throw new Error(`Unknown expression node ${node.type}`);
  }
}

function* walk(node) {
  yield node;
  for (const child of [node.object, node.key, node.operand, node.left, node.right, ...(node.args ?? [])]) {
    if (child) yield* walk(child);
  }
}

const TEMPLATE = /\$\{\{([\s\S]*?)\}\}/g;
const unwrap = (condition) => /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(condition)?.[1] ?? condition;

export const evaluate = (source, context) => evaluateNode(parseExpression(source), context);

/** Fill in every `${{ }}` of a workflow string, as the runner does before a shell sees it. */
export const interpolate = (text, context) =>
  String(text).replace(TEMPLATE, (_, source) => toText(evaluate(source, context)));

/** An `if:`, including the implicit `success() &&` when it names no status function. */
export function conditionHolds(condition, context) {
  if (condition === undefined) return (context.status ?? 'success') === 'success';
  const ast = parseExpression(unwrap(String(condition)));
  const statusFunctions = new Set(['always', 'success', 'failure', 'cancelled']);
  const namesStatus = [...walk(ast)].some((n) => n.type === 'call' && statusFunctions.has(n.name));
  if (!namesStatus && (context.status ?? 'success') !== 'success') return false;
  return truthy(evaluateNode(ast, context));
}

function pathOf(node) {
  if (node.type === 'root') return node.name;
  if (node.type !== 'member') return null;
  const parent = pathOf(node.object);
  return parent === null ? null : `${parent}.${node.key.type === 'literal' ? node.key.value : '*'}`;
}

/** Every context path (`github.event.action`) an expression reads. */
export function references(source) {
  return [...walk(parseExpression(source))].map(pathOf).filter((path) => path !== null);
}

/** Every context path any `if:` or `${{ }}` of a parsed workflow (or a part of one) reads. */
export function referencesIn(value, key = null) {
  if (Array.isArray(value)) return value.flatMap((v) => referencesIn(v));
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => referencesIn(v, k));
  if (typeof value !== 'string') return [];
  if (key === 'if') return references(unwrap(value));
  return [...value.matchAll(TEMPLATE)].flatMap((m) => references(m[1]));
}
