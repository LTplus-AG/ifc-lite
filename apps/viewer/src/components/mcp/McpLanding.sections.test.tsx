/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for the catalog and recipes sections of
 * `McpLanding` (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { CATEGORY_ORDER, RECIPES, toolsByCategory } from './data.js';
import { McpLanding } from './McpLanding.js';

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  cleanup();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

describe('McpLanding catalog and recipes sections (#13380)', () => {
  it('switches catalog categories and toggles tool detail panels', () => {
    const root = render(<McpLanding />);
    const toolsSection = root.querySelector('#tools');
    assert.ok(toolsSection, 'catalog section renders');

    const grouped = toolsByCategory();
    const nextCategory = CATEGORY_ORDER.find((cat) => cat !== 'Viewer' && (grouped.get(cat)?.length ?? 0) > 0);
    assert.ok(nextCategory, 'a non-default catalog category with tools exists');

    assert.equal(toolsSection.querySelector('h3')?.textContent, 'Viewer');

    const categoryButton = [...toolsSection.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes(nextCategory),
    );
    assert.ok(categoryButton, `category button for ${nextCategory} renders`);
    click(categoryButton);

    assert.equal(toolsSection.querySelector('h3')?.textContent, nextCategory);

    const firstTool = grouped.get(nextCategory)![0];
    const row = toolsSection.querySelector(`li[id="${firstTool.name}"]`);
    assert.ok(row, `tool row for ${firstTool.name} renders`);
    const toggle = row.querySelector<HTMLButtonElement>('button[aria-expanded]');
    assert.ok(toggle, 'tool row toggle renders');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(row.querySelector('pre'), null, 'detail panel is collapsed initially');

    click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    const exampleBlock = row.querySelector('pre');
    assert.ok(exampleBlock?.textContent?.includes(firstTool.name), 'expanded detail shows JSON-RPC example for tool');
    assert.ok(row.querySelector(`a[href^="/mcp/playground?prompt="]`), 'expanded detail shows playground CTA');

    click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(row.querySelector('pre'), null, 're-clicking collapses detail panel');
  });

  it('copies the link of a tool, and logs a refused clipboard instead of hiding it (#13382)', async () => {
    const refused = new Error('clipboard blocked');
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
          throw refused;
        },
      },
    });
    const warn = mock.method(console, 'warn', (..._args: unknown[]) => undefined);
    try {
      const root = render(<McpLanding />);
      const row = root.querySelector('#tools li[id]');
      const toggle = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
      assert.ok(row && toggle, 'a tool row renders');
      click(toggle);
      const link = row.querySelector(`a[href="#${row.id}"]`);
      assert.ok(link, 'the expanded detail shows the share link');
      click(link);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.equal(copied.length, 1);
      assert.equal(new URL(copied[0]).hash, `#${row.id}`);
      assert.ok(warn.mock.calls.some((call) => call.arguments.includes(refused)), 'the refusal is logged');
    } finally {
      warn.mock.restore();
    }
  });

  it('renders recipe cards and copies a recipe prompt to the clipboard', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });

    const root = render(<McpLanding />);
    const recipesSection = root.querySelector('#recipes');
    assert.ok(recipesSection, 'recipes section renders');

    const cards = recipesSection.querySelectorAll('article');
    assert.equal(cards.length, RECIPES.length);

    const firstCard = cards[0];
    const copyButton = firstCard.querySelector<HTMLButtonElement>('button');
    assert.ok(copyButton, 'recipe copy button renders');
    assert.match(copyButton.textContent ?? '', /Copy/i);

    click(copyButton);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    assert.deepEqual(copied, [RECIPES[0].prompt]);
    assert.match(copyButton.textContent ?? '', /Copied/i);
  });
});
