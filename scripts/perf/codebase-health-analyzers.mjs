/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deep structural analyzers backing `scripts/perf/codebase-health-scorecard.mjs`:
 *  - Rust production `.unwrap()` / `.expect()` census outside `#[cfg(test)]`
 *  - Re-exports TS/workspace/oxlint/Knip analyzers from `./codebase-health-ts.mjs`
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { stripComments } from '../check-float-sort-comparators.mjs';
import { countLines } from '../lib/module-size-ratchet.mjs';

export {
  analyzeWorkspaceGraph,
  assertOxlintTargets,
  parseKnipReport,
  parseKnipRun,
  parseOxlintReport, parseOxlintRun,
  runKnipSummary,
  runOxlintAndEffects,
} from './codebase-health-ts.mjs';

/** Mirrors `rust/processing/tests/common/source_walk.rs` skip directories. */
const RUST_SKIP_DIRS = new Set(['target', 'node_modules', '.git', 'dist', 'build']);
const RUST_ITEM_START_RE =
  /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:default|unsafe|async|const)\s+)*(?:extern(?:\s+"[^"]*")?\s+)?(?:fn|mod|impl|trait|struct|enum|union|type|static|const(?!\s*\{)|use|macro_rules!)\b/;

/** Mirrors `rust/processing/tests/common/source_walk.rs::is_exempt`. */
export function isRustExempt(rel) {
  const base = basename(rel);
  return ['/generated/', '/tests/', '/examples/', '/benches/', '/fuzz/'].some((s) => rel.includes(s))
    || base === 'tests.rs' || base.endsWith('_tests.rs') || base.endsWith('_test.rs');
}

function safeIsDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }
const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function walkFiles(dir, predicate, skipDirs, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Mirror `source_walk.rs` named skip set (`.git` is explicit; do not skip arbitrary dot-dirs).
    if (skipDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && safeIsDir(full));
    if (isDir) walkFiles(full, predicate, skipDirs, out);
    else if (predicate(entry.name, full)) out.push(full);
  }
}

function splitTopLevelCommas(expr) {
  const out = [];
  for (let d = 0, start = 0, i = 0; i <= expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') d += 1;
    else if (ch === ')') d -= 1;
    else if ((i === expr.length || ch === ',') && d === 0) {
      out.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  return out;
}

function isTestCfgPredicate(expr) {
  const s = expr.trim();
  if (s === 'test') return true;
  const allM = /^all\s*\(([\s\S]*)\)$/.exec(s);
  if (allM) return splitTopLevelCommas(allM[1]).some(isTestCfgPredicate);
  const anyM = /^any\s*\(([\s\S]*)\)$/.exec(s);
  if (!anyM) return false;
  const parts = splitTopLevelCommas(anyM[1]).filter(Boolean);
  return parts.length > 0 && parts.every(isTestCfgPredicate);
}

function isTestCfgAttr(body) {
  const s = body.trim();
  if (s === 'test') return true;
  const m = /^cfg\s*\(([\s\S]*)\)$/.exec(s);
  return m ? isTestCfgPredicate(m[1]) : false;
}

function hasAmbiguousAnyTest(expr) {
  const s = expr.trim();
  const anyM = /^any\s*\(([\s\S]*)\)$/.exec(s);
  if (anyM) {
    const parts = splitTopLevelCommas(anyM[1]);
    return parts.some((p) => isTestCfgPredicate(p) || hasAmbiguousAnyTest(p));
  }
  const allM = /^all\s*\(([\s\S]*)\)$/.exec(s);
  return allM ? splitTopLevelCommas(allM[1]).some(hasAmbiguousAnyTest) : false;
}

/** Count `#[cfg(...)]` attributes containing `any(..., test, ...)` with balanced predicate parsing. */
export function countAmbiguousCfgAnyTest(rawCode) {
  const stripped = stripComments(rawCode);
  let count = 0;
  const attrStartRe = /#\s*!?\s*\[/g;
  for (let m; (m = attrStartRe.exec(stripped)) !== null; ) {
    let close = m.index + m[0].length - 1;
    for (let d = 0; close < stripped.length; close += 1) {
      if (stripped[close] === '[') d += 1;
      else if (stripped[close] === ']' && --d === 0) break;
    }
    if (close >= stripped.length) break;
    const cfgM = /^cfg\s*\(([\s\S]*)\)$/.exec(stripped.slice(m.index + m[0].length, close).trim());
    if (cfgM && !isTestCfgPredicate(cfgM[1]) && hasAmbiguousAnyTest(cfgM[1])) count += 1;
  }
  return count;
}

function findMatchingAngleClose(code, openIdx, allowColon) {
  if (code[openIdx + 1] === '<' || code[openIdx - 1] === '<' || code[openIdx + 1] === '=') return -1;
  let depth = 1, b = 0, p = 0, k = 0;
  for (let j = openIdx + 1; j < code.length; j += 1) {
    const c = code[j];
    if (c === '{') b += 1; else if (c === '}') { if (b === 0) return -1; b -= 1; }
    else if (c === '(') p += 1; else if (c === ')') { if (p === 0) return -1; p -= 1; }
    else if (c === '[') k += 1; else if (c === ']') { if (k === 0) return -1; k -= 1; }
    else if (b === 0 && p === 0 && k === 0) {
      if (c === ';' || (c === '&' && code[j + 1] === '&') || (c === '|' && code[j + 1] === '|')) return -1;
      if (!allowColon && c === ':' && code[j + 1] !== ':' && code[j - 1] !== ':') return -1;
      if (c === '<' && code[j + 1] !== '<' && code[j - 1] !== '<' && code[j + 1] !== '=') depth += 1;
      else if (c === '>' && code[j - 1] !== '-' && code[j - 1] !== '=' && --depth === 0) return j;
    }
  }
  return -1;
}

/** Blank test-only Rust code (`#![cfg(test)]`, `#[cfg(test)]`, `#[cfg(all(test, ...))]`, `#[test]`). */
export function stripRustCfgTest(rawCode) {
  const strippedCode = stripComments(rawCode); // blanks comments, strings, raw strings, and char literals
  const chars = strippedCode.split('');
  const attrStartRe = /#\s*(!?)\s*\[/g;
  for (let m; (m = attrStartRe.exec(strippedCode)) !== null; ) {
    let close = m.index + m[0].length - 1;
    for (let d = 0; close < chars.length; close += 1) {
      if (chars[close] === '[') d += 1;
      else if (chars[close] === ']' && --d === 0) break;
    }
    if (close >= chars.length) break;
    if (!isTestCfgAttr(strippedCode.slice(m.index + m[0].length, close))) continue;
    if (m[1] === '!') {
      let depth = 0;
      for (let j = 0; j < m.index; j += 1) depth += chars[j] === '{' ? 1 : chars[j] === '}' ? -1 : 0;
      if (depth <= 0) return strippedCode.replace(/[^\n]/g, ' ');
      let j = m.index;
      for (let d = 0; j < chars.length; j += 1) {
        if (chars[j] === '{') d += 1;
        else if (chars[j] === '}' && --d < 0) break;
        if (chars[j] !== '\n') chars[j] = ' ';
      }
      attrStartRe.lastIndex = Math.max(attrStartRe.lastIndex, j);
      continue;
    }
    let i = close + 1;
    while (i < chars.length) {
      while (i < chars.length && /\s/.test(chars[i])) i += 1;
      if (chars[i] === '#' && chars[i + 1] === '[') {
        for (let d = 0; i < chars.length; i += 1) {
          if (chars[i] === '[') d += 1;
          else if (chars[i] === ']' && --d === 0) { i += 1; break; }
        }
      } else break;
    }
    const tail = strippedCode.slice(i);
    const isItem = RUST_ITEM_START_RE.test(tail);
    // Semicolon-terminated items/statements (`let`, `const` value, `static`, `type`, `use`, excluding inline `const { ... }` blocks) may hold `{ ... }` blocks before `;`.
    const isSemiItem = /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:default|unsafe|async)\s+)?(?:let|static|const(?!\s*(?:\{|(?:unsafe\s+)?(?:extern\b|fn\b)))|type|use)\b/.test(tail);
    const isExprStmt = /^(?:if|while|for|match|loop)\b/.test(tail);
    let brace = 0, paren = 0, bracket = 0, sawBrace = false;
    while (i < chars.length) {
      const ch = chars[i];
      if (ch === '{') {
        brace += 1;
        if (!isSemiItem && paren === 0 && bracket === 0) sawBrace = true;
      } else if (ch === '}') {
        if (brace === 0) break;
        if (--brace === 0 && !isSemiItem && sawBrace && paren === 0 && bracket === 0) {
          const after = strippedCode.slice(i + 1);
          if (/^\s*else\b/.test(after) || (!isItem && /^\s*(?:[.([?]|as\b)/.test(after))) sawBrace = false;
          else { chars[i++] = ' '; break; }
        }
      } else if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if (!isExprStmt && brace === 0 && paren === 0 && bracket === 0 && ch === '<') {
        const closeAngle = findMatchingAngleClose(strippedCode, i, isItem);
        if (closeAngle !== -1) {
          for (; i <= closeAngle; i += 1) if (chars[i] !== '\n') chars[i] = ' ';
          continue;
        }
      } else if (ch === ';' && brace === 0 && !sawBrace && paren === 0 && bracket === 0) {
        chars[i++] = ' '; break;
      } else if (!isItem && ch === ',' && brace === 0 && !sawBrace && paren === 0 && bracket === 0) {
        chars[i++] = ' '; break;
      }
      if (ch !== '\n') chars[i] = ' ';
      i += 1;
    }
    attrStartRe.lastIndex = Math.max(attrStartRe.lastIndex, i);
  }
  return chars.join('');
}

function rustCrateKey(relPath) {
  const parts = relPath.split('/');
  return parts.length >= 2 && (parts[0] === 'rust' || parts[0] === 'apps')
    ? `${parts[0]}/${parts[1]}`
    : parts[0] || 'other';
}

export function scanRustProduction(root) {
  const paths = [];
  for (const top of ['rust', 'apps']) {
    const abs = join(root, top);
    if (existsSync(abs)) walkFiles(abs, (name) => name.endsWith('.rs'), RUST_SKIP_DIRS, paths);
  }
  let measuredFiles = 0;
  let overLimitFiles = 0;
  let overLimitLines = 0;
  let unwrapTotal = 0;
  let expectTotal = 0;
  let ambiguousCfgTestAttrs = 0;
  const byCrate = new Map();
  const fileUnwraps = [];
  const overLimitTop = [];

  for (const abs of paths) {
    const rel = relative(root, abs).split(sep).join('/');
    if (isRustExempt(rel)) continue;
    measuredFiles += 1;
    const raw = readFileSync(abs, 'utf8');
    const lines = countLines(raw);
    if (lines > 400) {
      overLimitFiles += 1;
      overLimitLines += lines;
      overLimitTop.push({ path: rel, lines });
    }
    const stripped = stripComments(raw);
    ambiguousCfgTestAttrs += countAmbiguousCfgAnyTest(stripped);
    const prodCode = stripRustCfgTest(stripped);
    const unwraps = (prodCode.match(/\.\s*unwrap\s*\(/g) ?? []).length;
    const expects = (prodCode.match(/\.\s*expect\s*\(/g) ?? []).length;
    unwrapTotal += unwraps;
    expectTotal += expects;
    if (unwraps + expects > 0) {
      const crate = rustCrateKey(rel);
      const cur = byCrate.get(crate) ?? { unwrap: 0, expect: 0, total: 0 };
      cur.unwrap += unwraps;
      cur.expect += expects;
      cur.total += unwraps + expects;
      byCrate.set(crate, cur);
      fileUnwraps.push({ path: rel, unwrap: unwraps, expect: expects, total: unwraps + expects });
    }
  }

  overLimitTop.sort((a, b) => b.lines - a.lines || cmpAscii(a.path, b.path));
  fileUnwraps.sort((a, b) => b.total - a.total || cmpAscii(a.path, b.path));
  return {
    measuredFiles,
    liveOver400: { files: overLimitFiles, lines: overLimitLines, top: overLimitTop.slice(0, 15) },
    panicHotspots: {
      unwrap: unwrapTotal, expect: expectTotal, total: unwrapTotal + expectTotal,
      ambiguousCfgAnyTestAttrs: ambiguousCfgTestAttrs,
      byCrate: [...byCrate.entries()].map(([crate, c]) => ({ crate, ...c }))
        .sort((a, b) => b.total - a.total || cmpAscii(a.crate, b.crate)),
      topFiles: fileUnwraps.slice(0, 20),
    },
  };
}
