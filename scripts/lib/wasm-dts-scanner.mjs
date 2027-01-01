/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-dependency scanner for wasm-bindgen `--target web` `.d.ts` files.
 *
 * Uses Node builtins only (no `typescript` import) so `scripts/build-wasm.sh`
 * can stitch `pkg-extras` inside `pnpm install`-free CI jobs.
 */

const NON_METHOD_KEYWORDS = new Set([
  'static',
  'get',
  'set',
  'readonly',
  'abstract',
  'override',
  'constructor',
]);

function skipCommentOrString(text, i) {
  const ch = text[i];
  if (ch === '/' && text[i + 1] === '/') {
    const nl = text.indexOf('\n', i + 2);
    return nl === -1 ? text.length : nl + 1;
  }
  if (ch === '/' && text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2);
    if (end === -1) throw new Error('Unterminated block comment in .d.ts');
    return end + 2;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1;
    while (j < text.length) {
      if (text[j] === '\\') {
        j += 2;
        continue;
      }
      if (text[j] === ch) return j + 1;
      j++;
    }
    throw new Error('Unterminated string literal in .d.ts');
  }
  return i;
}

function skipTrivia(text, start, limit = text.length) {
  let i = start;
  let docStart = -1;
  while (i < limit) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 || nl >= limit ? limit : nl + 1;
      docStart = -1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end + 2 > limit) throw new Error('Unterminated block comment in .d.ts');
      if (text[i + 2] === '*' && text[i + 3] !== '/') {
        if (docStart === -1) docStart = i;
      } else {
        docStart = -1;
      }
      i = end + 2;
      continue;
    }
    break;
  }
  return { pos: i, declStart: docStart !== -1 ? docStart : i };
}

function findOpeningBrace(text, start, limit = text.length) {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  while (i < limit) {
    const skipped = skipCommentOrString(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const ch = text[i];
    if (ch === '{' && paren === 0 && bracket === 0 && angle === 0) return i;
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '<') angle++;
    else if (ch === '>' && angle > 0 && text[i - 1] !== '=') angle--;
    i++;
  }
  throw new Error('Expected opening brace in .d.ts declaration');
}

function findMatchingBrace(text, openIdx, limit = text.length) {
  let depth = 1;
  let i = openIdx + 1;
  while (i < limit && depth > 0) {
    const skipped = skipCommentOrString(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
    i++;
  }
  if (depth !== 0) throw new Error('Unterminated brace block in .d.ts');
  return i - 1;
}

function findStatementEnd(text, start, limit = text.length) {
  let i = start;
  let depth = 0;
  while (i < limit) {
    const skipped = skipCommentOrString(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const ch = text[i];
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if ((ch === '}' || ch === ')' || ch === ']') && depth > 0) depth--;
    else if (ch === ';' && depth === 0) return i;
    i++;
  }
  throw new Error('Unterminated statement in .d.ts');
}

export function parseTopLevelDecls(text) {
  const names = new Set();
  const decls = [];
  let ifcApi = null;
  let i = 0;

  while (i < text.length) {
    const { pos, declStart } = skipTrivia(text, i);
    if (pos >= text.length) break;
    const slice = text.slice(pos);
    let m;

    if (/^export\s+default\s+(?:declare\s+)?(?:abstract\s+)?class\b/.test(slice)) {
      i = findMatchingBrace(text, findOpeningBrace(text, pos)) + 1;
    } else if (/^export\s+default\b/.test(slice)) {
      i = findStatementEnd(text, pos) + 1;
    } else if ((m = /^export\s+(?:declare\s+)?(?:abstract\s+)?class\s+(\w+)/.exec(slice))) {
      const open = findOpeningBrace(text, pos + m[0].length);
      const close = findMatchingBrace(text, open);
      const decl = {
        kind: 'class',
        name: m[1],
        text: text.slice(declStart, close + 1),
        bodyStart: open + 1,
        bodyEnd: close,
        closeBrace: close,
      };
      names.add(decl.name);
      if (decl.name === 'IfcAPI') ifcApi = decl;
      decls.push(decl);
      i = close + 1;
    } else if ((m = /^export\s+(?:declare\s+)?interface\s+(\w+)/.exec(slice))) {
      const close = findMatchingBrace(text, findOpeningBrace(text, pos + m[0].length));
      names.add(m[1]);
      decls.push({ kind: 'interface', name: m[1], text: text.slice(declStart, close + 1) });
      i = close + 1;
    } else if ((m = /^export\s+(?:declare\s+)?(const\s+)?enum\s+(\w+)/.exec(slice))) {
      const close = findMatchingBrace(text, findOpeningBrace(text, pos + m[0].length));
      names.add(m[2]);
      decls.push({
        kind: m[1] ? 'const-enum' : 'enum',
        name: m[2],
        text: text.slice(declStart, close + 1),
      });
      i = close + 1;
    } else if ((m = /^export\s+(?:declare\s+)?function\s+(\w+)/.exec(slice))) {
      const semi = findStatementEnd(text, pos + m[0].length);
      names.add(m[1]);
      decls.push({ kind: 'function', name: m[1], text: text.slice(declStart, semi + 1) });
      i = semi + 1;
    } else if ((m = /^export\s+(?:declare\s+)?type\s+(\w+)/.exec(slice))) {
      const semi = findStatementEnd(text, pos + m[0].length);
      names.add(m[1]);
      decls.push({ kind: 'type', name: m[1], text: text.slice(declStart, semi + 1) });
      i = semi + 1;
    } else if ((m = /^export\s+(?:declare\s+)?(?:const|let|var)\s+(\w+)/.exec(slice))) {
      const semi = findStatementEnd(text, pos + m[0].length);
      names.add(m[1]);
      decls.push({ kind: 'var', name: m[1], text: text.slice(declStart, semi + 1) });
      i = semi + 1;
    } else if (/^declare\s+(?:module|namespace)\b/.test(slice)) {
      i = findMatchingBrace(text, findOpeningBrace(text, pos)) + 1;
    } else {
      i = findStatementEnd(text, pos) + 1;
    }
  }
  return { names, ifcApi, decls };
}

export function parseClassMembers(text, cls) {
  const members = [];
  let i = cls.bodyStart;

  while (i < cls.bodyEnd) {
    const { pos, declStart } = skipTrivia(text, i, cls.bodyEnd);
    if (pos >= cls.bodyEnd) break;
    const semi = findStatementEnd(text, pos, cls.bodyEnd);
    const body = text.slice(pos, semi + 1).trim();
    const fullText = text.slice(declStart, semi + 1).trim();
    i = semi + 1;

    if (/^(?:(?:public|protected|private)\s+)?constructor\s*\(/.test(body)) continue;
    if (/^\[Symbol\.dispose\]\s*\(/.test(body)) continue;

    const methodMatch =
      /^(?:(?:public|protected|private)\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(body);
    if (methodMatch && !NON_METHOD_KEYWORDS.has(methodMatch[1])) {
      const name = methodMatch[1];
      if (name === 'free') continue;
      members.push({ name, isMethod: true, text: fullText });
      continue;
    }
    const otherMatch =
      /^(?:(?:public|protected|private|static|readonly|abstract|override|get|set)\s+)*(\[[^\]]+\]|[A-Za-z_$][\w$]*)/.exec(
        body,
      );
    const name = otherMatch ? otherMatch[1] : body.slice(0, 40);
    if (name === 'free') continue;
    members.push({ name, isMethod: false, text: fullText });
  }
  return members;
}

export function stripExportedFunctionDts(dts, name) {
  const topRe = new RegExp(
    `(?:^[ \\t]*\\/\\*\\*(?:(?!\\*\\/)[\\s\\S])*\\*\\/[ \\t]*\\r?\\n)?^export\\s+(?:declare\\s+)?function\\s+${name}\\b[^;]*;[ \\t]*(?:\\r?\\n){1,2}`,
    'gm',
  );
  const initOutputRe = new RegExp(`^[ \\t]*readonly\\s+${name}\\s*:[^;]*;[ \\t]*\\r?\\n?`, 'gm');
  return dts.replace(topRe, '').replace(initOutputRe, '');
}
