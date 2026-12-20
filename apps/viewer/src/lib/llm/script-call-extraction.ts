/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text-level extraction of `bim.create.<method>(...)` calls and the property
 * values inside their parameter objects. Pure string scanning, shared by the
 * preflight validators; nothing here evaluates the script.
 */

import { getLineAndColumn, scanToMatching, splitTopLevelItems } from './script-scan-helpers.js';

export function hasKey(body: string, key: string): boolean {
  return new RegExp(String.raw`\b${key}\s*:`, 'm').test(body);
}

export function findPropertyValue(body: string, key: string): string | null {
  const match = new RegExp(String.raw`\b${key}\s*:\s*`, 'm').exec(body);
  if (!match || match.index === undefined) return null;
  const start = match.index + match[0].length;
  const trimmed = body.slice(start).trimStart();
  if (!trimmed) return null;
  const offset = body.slice(start).length - trimmed.length;
  const absolute = start + offset;
  const first = body[absolute];
  if (first === '[') {
    const end = scanToMatching(body, absolute, '[', ']');
    return end >= 0 ? body.slice(absolute, end + 1) : null;
  }
  if (first === '{') {
    const end = scanToMatching(body, absolute, '{', '}');
    return end >= 0 ? body.slice(absolute, end + 1) : null;
  }
  const rest = body.slice(absolute);
  const top = splitTopLevelItems(rest);
  return top[0] ?? null;
}

export function getArrayLiteralArity(body: string, key: string): number | null {
  const value = findPropertyValue(body, key);
  if (!value || !value.startsWith('[')) return null;
  return splitTopLevelItems(value.slice(1, -1)).length;
}

export function getArrayLiteralItems(body: string, key: string): string[] | null {
  const value = findPropertyValue(body, key);
  if (!value || !value.startsWith('[')) return null;
  return splitTopLevelItems(value.slice(1, -1));
}

export function parseNumericPointLiteral(body: string, key: string): number[] | null {
  const value = findPropertyValue(body, key);
  if (!value || !value.startsWith('[')) return null;
  const parts = splitTopLevelItems(value.slice(1, -1));
  if (parts.length === 0) return null;
  const nums = parts.map((part) => Number(part.trim()));
  if (nums.some((n) => Number.isNaN(n))) return null;
  return nums;
}

export function getObjectBodiesForMethod(code: string, methodName: string): string[] {
  const marker = `bim.create.${methodName}(`;
  const bodies: string[] = [];
  let start = 0;
  while (true) {
    const idx = code.indexOf(marker, start);
    if (idx < 0) break;
    const openParen = idx + marker.length - 1;
    const closeParen = scanToMatching(code, openParen, '(', ')');
    if (closeParen < 0) break;
    const callBody = code.slice(openParen + 1, closeParen);
    let lastObject: string | null = null;
    for (let i = 0; i < callBody.length; i++) {
      if (callBody[i] !== '{') continue;
      const closeBrace = scanToMatching(callBody, i, '{', '}');
      if (closeBrace < 0) break;
      lastObject = callBody.slice(i + 1, closeBrace);
      i = closeBrace;
    }
    if (lastObject) bodies.push(lastObject);
    start = closeParen + 1;
  }
  return bodies;
}

interface MethodCallMatch {
  methodName: string;
  range: { from: number; to: number };
  snippet: string;
  line: number;
  column: number;
  unterminated: boolean;
}

export function getMethodCalls(code: string, methodName: string): MethodCallMatch[] {
  const marker = `bim.create.${methodName}(`;
  const matches: MethodCallMatch[] = [];
  let start = 0;

  while (true) {
    const idx = code.indexOf(marker, start);
    if (idx < 0) break;
    const openParen = idx + marker.length - 1;
    const closeParen = scanToMatching(code, openParen, '(', ')');
    const unterminated = closeParen < 0;
    const end = unterminated ? findFallbackCallEnd(code, idx + marker.length) : closeParen + 1;
    const { line, column } = getLineAndColumn(code, idx);

    matches.push({
      methodName,
      range: { from: idx, to: end },
      snippet: code.slice(idx, end).trimEnd(),
      line,
      column,
      unterminated,
    });

    start = Math.max(end, idx + marker.length);
  }

  return matches;
}

function findFallbackCallEnd(code: string, start: number): number {
  const candidates = [
    code.indexOf('\n//', start),
    code.indexOf('\nconst ', start),
    code.indexOf('\nlet ', start),
    code.indexOf('\nvar ', start),
    code.indexOf('\nbim.create.', start),
    code.indexOf('\n\n', start),
  ].filter((value) => value >= 0);

  return candidates.length > 0 ? Math.min(...candidates) : code.length;
}
