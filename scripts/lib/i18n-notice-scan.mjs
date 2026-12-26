/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The second detector `check-i18n-literals.mjs` runs (#14708, #14753): fixed
 * text that reaches the user outside JSX.
 *
 * - `toast.anything(…)` except `dismiss`, also as `m.toast.anything(…)`: the
 *   message, and the label of its action.
 * - The helpers in `NOTICE_HELPERS`, which pass their message on to a toast in
 *   another file.
 * - `{ ok: false, reason: … }`, only where asked for: the reason of a refusal
 *   that a translated message quotes.
 *
 * The text may sit in the call, or in a variable or function of the same file
 * that the call uses; scopes are respected, so an unrelated variable of the same
 * name does not count. Text that comes from another module is not followed.
 */

import ts from 'typescript';
import { isAllowlistedLiteral } from './i18n-literals-scan.mjs';

/**
 * Which argument is the message. Add a helper here when it hands a finished text to a toast.
 * `showLoadError` has two shapes: the one a load is given starts with the message, the one of `lib/analytics` has two setters before it.
 */
const NOTICE_HELPERS = new Map([['notifyCommandRefusal', [0]], ['notifyDeviceHealth', [1]], ['showLoadError', [0, 2]], ['reportFederationError', [0]]]);

/** Whether `source` can hold a notice at all; a cheap check before it is parsed. */
export const mayHoldNotice = (source) => source.includes('toast') || [...NOTICE_HELPERS.keys()].some((name) => source.includes(name));

/** The declaration `name` refers to at `from`: the one in the innermost scope around it. */
function declarationOf(name, from) {
  for (let scope = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => bindsName(p.name, name))) return null;
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isCaseOrDefaultClause(scope) ? scope.statements : [];
    for (const statement of statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (bindsName(declaration.name, name)) return ts.isIdentifier(declaration.name) ? declaration.initializer ?? null : null;
      }
    }
  }
  return null;
}

function bindsName(binding, name) {
  if (ts.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some((element) => !ts.isOmittedExpression(element) && bindsName(element.name, name));
}

/** What a function can return: its expression body, or every `return` that is its own. */
function returnedExpressions(fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const found = [];
  const visit = (node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
}

/** Every fixed piece of text `expr` can put into a message. */
function textsOf(expr, seen = new Set()) {
  const all = (...parts) => parts.flatMap((part) => textsOf(part, seen));
  if (ts.isStringLiteralLike(expr)) return [expr.text];
  if (ts.isTemplateExpression(expr)) {
    return [expr.head.text, ...expr.templateSpans.flatMap((span) => [...all(span.expression), span.literal.text])];
  }
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) {
    return all(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) return all(expr.whenTrue, expr.whenFalse);
  if (ts.isBinaryExpression(expr)) {
    switch (expr.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken: return all(expr.right);
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken: return all(expr.left, expr.right);
      default: return []; // a comparison is not text
    }
  }
  if (ts.isArrayLiteralExpression(expr)) return all(...expr.elements);
  if (ts.isSpreadElement(expr)) return all(expr.expression);
  // `[a, b].join(' ')`
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'join') {
    return all(expr.expression.expression);
  }
  const called = ts.isCallExpression(expr);
  const name = called ? expr.expression : expr;
  if (!ts.isIdentifier(name)) return [];
  const declaration = declarationOf(name.text, expr);
  if (!declaration || seen.has(declaration)) return [];
  const next = new Set(seen).add(declaration);
  if (ts.isFunctionLike(declaration)) return called ? returnedExpressions(declaration).flatMap((e) => textsOf(e, next)) : [];
  return called ? [] : textsOf(declaration, next);
}

/** The value of `{ name: value }` or of the shorthand `{ name }`. */
function propertyNamed(object, name) {
  for (const p of object.properties) {
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
  }
  return undefined;
}

/** The object literals `expr` can be: itself, a branch or element of it, or through variables. */
function objectsOf(expr, seen = new Set()) {
  const all = (...parts) => parts.flatMap((part) => objectsOf(part, seen));
  if (ts.isObjectLiteralExpression(expr)) return [expr];
  if (ts.isArrayLiteralExpression(expr)) return all(...expr.elements);
  if (ts.isConditionalExpression(expr)) return all(expr.whenTrue, expr.whenFalse);
  if (ts.isBinaryExpression(expr)) {
    switch (expr.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken: return all(expr.right);
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken: return all(expr.left, expr.right);
      default: return [];
    }
  }
  if (ts.isSpreadElement(expr) || ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return all(expr.expression);
  }
  const declaration = ts.isIdentifier(expr) ? declarationOf(expr.text, expr) : null;
  return declaration && !seen.has(declaration) ? objectsOf(declaration, new Set(seen).add(declaration)) : [];
}

const isToast = (expr) => (ts.isIdentifier(expr) ? expr : ts.isPropertyAccessExpression(expr) ? expr.name : null)?.text === 'toast';

const isFalse = (expr) => expr.kind === ts.SyntaxKind.FalseKeyword || (ts.isAsExpression(expr) && isFalse(expr.expression));

/** Whether `expr` is a `{ labelKey }` in every case, not only in one branch of it. */
function isAlwaysTranslated(expr, seen = new Set()) {
  if (ts.isObjectLiteralExpression(expr)) return Boolean(propertyNamed(expr, 'labelKey'));
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) return isAlwaysTranslated(expr.expression, seen);
  if (ts.isConditionalExpression(expr)) return isAlwaysTranslated(expr.whenTrue, seen) && isAlwaysTranslated(expr.whenFalse, seen);
  if (ts.isBinaryExpression(expr)) {
    const { kind } = expr.operatorToken;
    return (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) && isAlwaysTranslated(expr.right, seen);
  }
  const declaration = ts.isIdentifier(expr) ? declarationOf(expr.text, expr) : null;
  return Boolean(declaration) && !seen.has(declaration) && isAlwaysTranslated(declaration, new Set(seen).add(declaration));
}

/**
 * The texts of `{ ok: false, reason }`, `{ ok: false, message }`, `{ error }` and `{ refused }`.
 * English beside a `message: { labelKey }` or `shown: { labelKey }` is the script's copy of a translated refusal (#14777).
 */
function refusalTextsIn(object) {
  const message = propertyNamed(object, 'message');
  if ([message, propertyNamed(object, 'shown')].some((carried) => carried && isAlwaysTranslated(carried))) return [];
  const ok = propertyNamed(object, 'ok') ?? propertyNamed(object, 'supported');
  if (ok) return isFalse(ok) ? [propertyNamed(object, 'reason'), message].filter(Boolean) : [];
  return [propertyNamed(object, 'error'), propertyNamed(object, 'refused')].filter(Boolean);
}

/** Whether text is written at `expr` itself; text behind a name is found where that name is thrown or shown. */
function ownText(expr) {
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return ownText(expr.expression);
  if (ts.isConditionalExpression(expr)) return ownText(expr.whenTrue) || ownText(expr.whenFalse);
  return ts.isStringLiteralLike(expr) || ts.isTemplateExpression(expr);
}

/** The expressions of `node` that a user reads, if it is one of the shapes above. */
function messagesIn(node, refusals) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && isToast(node.expression.expression) && node.expression.name.text !== 'dismiss') {
    const [message, action] = node.arguments;
    const labels = action ? objectsOf(action).map((object) => propertyNamed(object, 'label')) : [];
    return [message, ...labels].filter(Boolean);
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && NOTICE_HELPERS.has(node.expression.text)) {
    return NOTICE_HELPERS.get(node.expression.text).map((index) => node.arguments[index]).filter(Boolean);
  }
  if (refusals && ts.isObjectLiteralExpression(node)) return refusalTextsIn(node);
  if (refusals && ts.isThrowStatement(node) && ts.isNewExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Error') {
    const [text] = node.expression.arguments ?? [];
    // `new Error(`${what}: ${reason}`)` hands on a finished sentence; a fixed one is new English.
    return refusals === 'thrown' && text ? [text] : [];
  }
  // A helper that hands its caller a finished sentence, such as the hint of an empty chart (#14911).
  if (refusals === 'thrown' && ts.isReturnStatement(node) && node.expression) return ownText(node.expression) ? [node.expression] : [];
  if (refusals === 'thrown' && ts.isArrowFunction(node) && !ts.isBlock(node.body)) return ownText(node.body) ? [node.body] : [];
  return [];
}

const hasSpace = (text) => /\s/.test(text.trim());

/**
 * A bare code (`'cap'`) names a refusal for the caller; a sentence is for the user.
 * A placeholder can split one so that no piece has a space inside it: `Wall ${id} missing`.
 * An allowlisted piece (`IFC`) is no finding by itself, but it is part of the sentence.
 */
function sentenceIn(texts) {
  const own = texts.filter((text) => !isAllowlistedLiteral(text));
  return own.find(hasSpace) ?? (own.length > 0 && hasSpace(texts.join('')) ? texts.map((text) => text.trim()).filter(Boolean).join(' … ') : undefined);
}

/**
 * `refusals`: also the reasons an operation refuses with; `'thrown'` adds the
 * errors it throws and the sentences it returns, for code whose caller shows them.
 * Fixed texts, each with its line. A message counts once however many pieces it has.
 */
export function findNoticeLiterals(source, { fileName = 'fixture.ts', refusals = false } = {}) {
  const kind = fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const visit = (node) => {
    for (const message of messagesIn(node, refusals)) {
      const texts = textsOf(message);
      const text = refusals && !ts.isCallExpression(node) ? sentenceIn(texts) : texts.find((piece) => !isAllowlistedLiteral(piece));
      if (text) found.push({ line: sourceFile.getLineAndCharacterOfPosition(message.getStart()).line + 1, text: text.trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}
