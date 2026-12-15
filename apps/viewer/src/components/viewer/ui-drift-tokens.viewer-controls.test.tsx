/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * UI drift burn-down for top-level viewer controls (#13381): the boolean
 * choices, the searchable select and the script editor render the shell's
 * semantic tokens (#13276's mapping: inputs `border-input`, neutral fills and
 * hovers `bg-muted`, muted text `text-muted-foreground`, popovers
 * `border-border`) instead of raw zinc/white classes or hex, and still work.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render } from '@/test/render';
import { setLocale } from '@/i18n';
import { CodeEditor } from './CodeEditor';
import { PropertyBooleanChoices } from './PropertyBooleanChoices';
import { SearchableSelect } from './SearchableSelect';

const RAW_COLOUR_CLASS = /(?:^|[\s:])(?:bg|text|border|ring)-(?:zinc|amber|blue|white|black)(?:-\d{2,3})?(?:\/\d{1,3})?(?=\s|$)/;

function classesUnder(root: ParentNode): string[] {
  return [...root.querySelectorAll('[class]')].map((el) => el.getAttribute('class') ?? '');
}

function assertTokens(el: Element | null | undefined, ...tokens: string[]) {
  assert.ok(el, 'element rendered');
  for (const token of tokens) assert.ok(el.classList.contains(token), `${token} in "${el.getAttribute('class')}"`);
}

beforeEach(() => setLocale('en'));
afterEach(() => cleanup());

describe('viewer control tokens (#13381 drift batch b)', () => {
  it('boolean choices: unselected chips use input border, muted ink and muted hover; a click still chooses', () => {
    const chosen: string[] = [];
    const root = render(<PropertyBooleanChoices value="true" onChange={(v) => chosen.push(v)} />);
    const labels = [...root.querySelectorAll('label')];
    assert.equal(labels.length, 3);
    const unselected = labels.filter((label) => !label.classList.contains('bg-overlay-accent'));
    assert.equal(unselected.length, 2);
    for (const label of unselected) assertTokens(label, 'bg-card', 'text-muted-foreground', 'border-input', 'hover:bg-muted');
    assert.deepEqual(classesUnder(root).filter((c) => RAW_COLOUR_CLASS.test(c)), []);
    click(unselected[1].querySelector('input')!);
    assert.deepEqual(chosen, ['false']);
  });

  it('searchable select: input-bordered trigger, border-bordered popover, muted option hover; picking still changes', () => {
    const picked: string[] = [];
    const root = render(<SearchableSelect value="" options={['IfcWall', 'IfcSlab']} onChange={(v) => picked.push(v)} />);
    const trigger = root.querySelector('button')!;
    assertTokens(trigger, 'bg-card', 'border-input');
    click(trigger);
    const option = [...document.querySelectorAll('button')].find((b) => b.textContent === 'IfcSlab');
    assertTokens(option, 'hover:bg-muted');
    const popover = option!.closest('.bg-popover');
    assertTokens(popover, 'border-border');
    assert.deepEqual(classesUnder(document.body).filter((c) => RAW_COLOUR_CLASS.test(c)), []);
    click(option!);
    assert.deepEqual(picked, ['IfcSlab']);
  });

  it('script editor: its CodeMirror theme reads the shell ink/paper variables, not fixed hex', () => {
    render(<CodeEditor value="console.log(1)" onChange={() => {}} />);
    const css = [
      ...[...document.querySelectorAll('style')].map((s) => s.textContent ?? ''),
      ...(document.adoptedStyleSheets ?? []).flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)),
    ].join('\n');
    assert.match(css, /var\(--ifl-ink\)/, 'editor text and caret follow the shell ink');
    assert.match(css, /var\(--ifl-paper\)/, 'tooltips sit on the shell paper');
    assert.doesNotMatch(css, /#e4e4e7|#18181b|#1c1c22|#71717a|#a1a1aa/i, 'no fixed zinc hex is left in the editor theme');
  });
});
