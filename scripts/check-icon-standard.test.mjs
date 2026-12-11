/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = resolve(REPO_ROOT, 'scripts/check-icon-standard.mjs');

const tempDirs = [];

function makeTempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-icon-std-'));
  tempDirs.push(dir);
  return dir;
}

function writeFixture(root, relPath, content) {
  const fullPath = join(root, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
}

async function loadChecker() {
  assert.ok(existsSync(SCRIPT_PATH), 'scripts/check-icon-standard.mjs must exist');
  return import(pathToFileURL(SCRIPT_PATH).href);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('check-icon-standard guard', () => {
  it('passes against the real repository with zero violations', async () => {
    const { checkIconStandard } = await loadChecker();
    const violations = checkIconStandard(REPO_ROOT);
    assert.deepEqual(violations, []);
  });

  it('rejects house SVGs with non-1px stroke-width or wrong viewBox', async () => {
    const { checkIconSvgs } = await loadChecker();
    const root = makeTempRoot();
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-stroke.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path stroke="#000" stroke-width="1.5" d="M2 2h20"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-single-quote.svg',
      "<svg width='24' height='24' viewBox='0 0 24 24' fill='none'><path stroke='#000' stroke-width='3' d='M2 2h20'/></svg>",
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/good-single-quote.svg',
      "<svg width='24' height='24' viewBox='0 0 24 24' fill='none'><path stroke='#000' stroke-width='1' d='M2 2h20'/></svg>",
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-box.svg',
      '<svg width="24" height="24" viewBox="0 0 16 16" fill="none"><path stroke="#000" stroke-width="1" d="M2 2h12"/></svg>',
    );

    const violations = checkIconSvgs(root);
    assert.equal(violations.length, 3);
    assert.ok(violations.some((v) => v.includes('bad-stroke.svg') && v.includes('stroke-width')));
    assert.ok(violations.some((v) => v.includes('bad-single-quote.svg') && v.includes('stroke-width')));
    assert.ok(violations.some((v) => v.includes('bad-box.svg') && v.includes('viewBox')));
    assert.equal(violations.some((v) => v.includes('good-single-quote.svg')), false);
  });

  it('rejects non-1px CSS stroke-width in inline style attributes and <style> blocks', async () => {
    const { checkIconSvgs } = await loadChecker();
    const root = makeTempRoot();
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-inline-style.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path style="stroke:black;stroke-width:3px" d="M0 0h24"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-inline-comment.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path style="stroke-width: /*x*/ 2.5px !important" d="M0 0h24"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-style-tag.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><style>.thick { stroke-width: 2px; }</style><path class="thick" d="M0 0h24"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/bad-unit.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path stroke-width="1pt" d="M0 0h24"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/good-inline-style.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path style="stroke:black;stroke-width: 1px" d="M0 0h24"/></svg>',
    );
    writeFixture(
      root,
      'apps/viewer/src/icons/good-attr-px.svg',
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path stroke="#000" stroke-width="1px" d="M0 0h24"/></svg>',
    );

    const violations = checkIconSvgs(root);
    assert.equal(violations.length, 4);
    assert.ok(violations.some((v) => v.includes('bad-inline-style.svg')));
    assert.ok(violations.some((v) => v.includes('bad-inline-comment.svg')));
    assert.ok(violations.some((v) => v.includes('bad-style-tag.svg')));
    assert.ok(violations.some((v) => v.includes('bad-unit.svg')));
    assert.equal(violations.some((v) => v.includes('good-inline-style.svg')), false);
    assert.equal(violations.some((v) => v.includes('good-attr-px.svg')), false);
  });

  it('rejects non-chevron lucide imports and optional icon regression in ribbon', async () => {
    const { checkRibbonIconImports } = await loadChecker();
    const root = makeTempRoot();
    writeFixture(
      root,
      'apps/viewer/src/components/viewer/ribbon/tabs/DemoTab.tsx',
      "import { Eye, ChevronDown } from 'lucide-react';\nexport function DemoTab() { return <Eye />; }\n",
    );
    writeFixture(
      root,
      'apps/viewer/src/components/viewer/ribbon/command-button.tsx',
      "export type RibbonCommandButtonProps = { icon?: unknown; };\nexport const X = () => icon ?? command.icon;\n",
    );

    const violations = checkRibbonIconImports(root);
    assert.ok(violations.some((v) => v.includes('DemoTab.tsx') && v.includes('Eye')));
    assert.ok(violations.some((v) => v.includes('command-button.tsx') && v.includes('icon?:')));
    assert.ok(violations.some((v) => v.includes('command-button.tsx') && v.includes('command.icon')));
  });

  it('rejects Lucide JSX strokeWidth > 2 overrides in viewer components', async () => {
    const { checkLucideStrokeWeights } = await loadChecker();
    const root = makeTempRoot();
    writeFixture(
      root,
      'apps/viewer/src/components/mcp/BadButton.tsx',
      "import { ArrowUp, Square } from 'lucide-react';\nexport function BadButton() { return <ArrowUp size={14} strokeWidth={2.5} />; }\n",
    );
    writeFixture(
      root,
      'apps/viewer/src/components/mcp/SpacedBadButton.tsx',
      "import { ArrowUp } from 'lucide-react';\nexport function SpacedBadButton() { return <ArrowUp size={14} strokeWidth = {2.5} />; }\n",
    );
    writeFixture(
      root,
      'apps/viewer/src/components/mcp/SpacedGoodButton.tsx',
      "import { ArrowUp } from 'lucide-react';\nexport function SpacedGoodButton() { return <ArrowUp size={14} strokeWidth = {2} />; }\n",
    );

    const violations = checkLucideStrokeWeights(root);
    assert.equal(violations.length, 2);
    assert.ok(violations.some((v) => v.includes('BadButton.tsx') && v.includes('2.5')));
    assert.ok(violations.some((v) => v.includes('SpacedBadButton.tsx') && v.includes('2.5')));
    assert.equal(violations.some((v) => v.includes('SpacedGoodButton.tsx')), false);
  });
});
