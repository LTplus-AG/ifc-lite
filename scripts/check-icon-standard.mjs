#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: every viewer ribbon/chrome button icon follows the 1px monochrome
 * house icon standard (`apps/viewer/src/icons/*.svg`) instead of silently
 * falling back to 2px Lucide glyphs or thick stroke overrides.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const ALLOWED_RIBBON_LUCIDE = new Set([
  'ChevronDown',
  'ChevronUp',
  'ChevronLeft',
  'ChevronRight',
]);

const ALLOWED_RIBBON_LUCIDE_BY_FILE = new Map([
  ['apps/viewer/src/components/viewer/ribbon/RibbonSwitchNotice.tsx', new Set(['PanelTop', 'X'])],
]);

function walkFiles(dir, predicate) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, predicate));
    else if (predicate(full)) results.push(full);
  }
  return results.sort();
}

function toPosix(path) {
  return path.replace(/\\/g, '/');
}

function parseLucideValueImports(source) {
  const names = [];
  const importRe = /import\s+(?!type\b)\{([^}]*)\}\s*from\s*['"]lucide-react['"]/g;
  let match;
  while ((match = importRe.exec(source))) {
    for (const rawSpec of match[1].split(',')) {
      const cleaned = rawSpec.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!cleaned || /^type\b/.test(cleaned)) continue;
      const [importedPart, localPart] = cleaned.split(/\s+as\s+/).map((s) => s.trim());
      if (importedPart) {
        names.push({ imported: importedPart, local: localPart || importedPart });
      }
    }
  }
  return names;
}

function readJsxOpeningTag(source, startIndex) {
  let braceDepth = 0;
  let quote = null;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') { braceDepth += 1; continue; }
    if (ch === '}') { if (braceDepth > 0) braceDepth -= 1; continue; }
    if (ch === '>' && braceDepth === 0) return source.slice(startIndex, i + 1);
  }
  return source.slice(startIndex);
}

function parseSvgStrokeWidth(raw) {
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:px)?\s*(?:!important\s*)?$/i.exec(raw);
  return match ? Number(match[1]) : Number.NaN;
}

/** Rule 1: every custom icon SVG in `apps/viewer/src/icons/` must use 24x24 viewBox and 1px strokes. */
export function checkIconSvgs(root = REPO_ROOT) {
  const iconsDir = join(root, 'apps/viewer/src/icons');
  const violations = [];
  for (const file of walkFiles(iconsDir, (p) => p.endsWith('.svg'))) {
    const rel = toPosix(relative(root, file));
    const svg = readFileSync(file, 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    if (!/\bviewBox\s*=\s*(?:"0 0 24 24"|'0 0 24 24')/.test(svg)) {
      violations.push(`${rel}: expected viewBox="0 0 24 24"`);
    }
    for (const m of svg.matchAll(/\bstroke-width\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      const raw = m[1] ?? m[2];
      const width = parseSvgStrokeWidth(raw);
      if (!Number.isFinite(width) || width !== 1) {
        violations.push(`${rel}: stroke-width="${raw}" violates 1px house icon standard`);
      }
    }
    for (const styleAttr of svg.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const decls = styleAttr[1] ?? styleAttr[2] ?? '';
      for (const m of decls.matchAll(/(?:^|;)\s*stroke-width\s*:\s*([^;]+)/gi)) {
        const raw = m[1].trim();
        const width = parseSvgStrokeWidth(raw);
        if (!Number.isFinite(width) || width !== 1) {
          violations.push(`${rel}: style stroke-width: ${raw} violates 1px house icon standard`);
        }
      }
    }
    for (const styleTag of svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      for (const m of styleTag[1].matchAll(/(?:^|[{;])\s*stroke-width\s*:\s*([^;{}]+)/gi)) {
        const raw = m[1].trim();
        const width = parseSvgStrokeWidth(raw);
        if (!Number.isFinite(width) || width !== 1) {
          violations.push(`${rel}: <style> stroke-width: ${raw} violates 1px house icon standard`);
        }
      }
    }
  }
  return violations;
}

/** Rule 2: ribbon modules may import only structural chevrons from Lucide, and `command-button.tsx` must require `icon`. */
export function checkRibbonIconImports(root = REPO_ROOT) {
  const ribbonDir = join(root, 'apps/viewer/src/components/viewer/ribbon');
  const violations = [];
  for (const file of walkFiles(ribbonDir, (p) => /\.(ts|tsx)$/.test(p) && !/\.test\.(ts|tsx)$/.test(p))) {
    const rel = toPosix(relative(root, file));
    const source = readFileSync(file, 'utf8');
    const perFileAllowed = ALLOWED_RIBBON_LUCIDE_BY_FILE.get(rel);
    for (const { imported } of parseLucideValueImports(source)) {
      if (!ALLOWED_RIBBON_LUCIDE.has(imported) && !perFileAllowed?.has(imported)) {
        violations.push(`${rel}: disallowed Lucide ribbon icon "${imported}" — use a 1px house icon from @/icons`);
      }
    }
    if (/import\s+\*\s+as\s+\w+\s+from\s*['"]lucide-react['"]/.test(source)) {
      violations.push(`${rel}: namespace import from "lucide-react" is disallowed in ribbon chrome`);
    }
  }

  const commandButtonPath = join(ribbonDir, 'command-button.tsx');
  if (existsSync(commandButtonPath)) {
    const rel = toPosix(relative(root, commandButtonPath));
    const source = readFileSync(commandButtonPath, 'utf8');
    if (/\bicon\?:/.test(source)) {
      violations.push(`${rel}: RibbonCommandButtonProps.icon must be required (no "icon?:")`);
    }
    if (/\?\?\s*command\.icon\b/.test(source)) {
      violations.push(`${rel}: must not fall back to command.icon ("?? command.icon")`);
    }
  }
  return violations;
}

/** Rule 3: viewer components must not give Lucide icons strokeWeight > 2 overrides. */
export function checkLucideStrokeWeights(root = REPO_ROOT) {
  const componentsDir = join(root, 'apps/viewer/src/components');
  const violations = [];
  for (const file of walkFiles(componentsDir, (p) => p.endsWith('.tsx') && !p.endsWith('.test.tsx'))) {
    const rel = toPosix(relative(root, file));
    const source = readFileSync(file, 'utf8');
    const imports = parseLucideValueImports(source);
    if (imports.length === 0) continue;

    const locals = imports.map((entry) => entry.local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const tagRe = new RegExp(`<(${locals.join('|')})\\b`, 'g');
    let match;
    while ((match = tagRe.exec(source))) {
      const openingTag = readJsxOpeningTag(source, match.index);
      const swMatch = /\bstrokeWidth\s*=\s*(?:\{\s*([\d.]+)\s*\}|"([\d.]+)"|'([\d.]+)')/.exec(openingTag);
      if (!swMatch) continue;
      const width = Number(swMatch[1] ?? swMatch[2] ?? swMatch[3]);
      if (Number.isFinite(width) && width > 2) {
        const line = source.slice(0, match.index).split('\n').length;
        violations.push(`${rel}:${line}: <${match[1]} strokeWidth={${width}} /> exceeds max 2px weight`);
      }
    }
  }
  return violations;
}

export function checkIconStandard(root = REPO_ROOT) {
  return [
    ...checkIconSvgs(root),
    ...checkRibbonIconImports(root),
    ...checkLucideStrokeWeights(root),
  ];
}

if (isMainEntry(import.meta.url)) {
  const violations = checkIconStandard(REPO_ROOT);
  if (violations.length > 0) {
    console.error('Icon standard check failed:');
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exitCode = 1;
  } else {
    console.log('Icon standard check passed (all house SVGs 1px, all ribbon commands standardized, no >2px Lucide overrides).');
  }
}
