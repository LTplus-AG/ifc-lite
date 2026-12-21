/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for the install section and hero stage extracted
 * from `McpLanding` (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import { advance, cleanup, click, press, render } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { CLIENTS, makeConfigSnippet } from './data.js';
import { HERO_STEPS } from './HeroScene.js';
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

describe('McpLanding install section and hero stage (#13380)', () => {
  it('opens client install detail modal, copies config snippet, and opens Goose modal', async () => {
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
    const installSection = root.querySelector('#install');
    assert.ok(installSection, 'install section renders');

    const primaryClient = CLIENTS.find((c) => c.id !== 'goose')!;
    const primaryButton = [...installSection.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes(primaryClient.name),
    );
    assert.ok(primaryButton, `install card for ${primaryClient.name} renders`);

    click(primaryButton);
    await advance(0);

    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog, 'install detail dialog opens');
    const snippetBlock = dialog.querySelector('pre');
    assert.equal(snippetBlock?.textContent, makeConfigSnippet(primaryClient.id));

    const copyButton = [...dialog.querySelectorAll('button')].find((btn) =>
      /copy/i.test(btn.textContent ?? ''),
    );
    assert.ok(copyButton, 'copy config button renders inside dialog');
    click(copyButton);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.deepEqual(copied, [makeConfigSnippet(primaryClient.id)]);
    assert.match(copyButton.textContent ?? '', /copied/i);

    press(dialog, 'Escape');
    await advance(0);

    const goose = CLIENTS.find((c) => c.id === 'goose');
    if (goose) {
      const gooseButton = [...installSection.querySelectorAll('button')].find((btn) =>
        btn.textContent?.includes(goose.name),
      );
      assert.ok(gooseButton, 'Goose install row renders');
      click(gooseButton);
      await advance(0);
      const gooseDialog = document.body.querySelector('[role="dialog"]');
      assert.equal(gooseDialog?.querySelector('pre')?.textContent, makeConfigSnippet('goose'));
    }
  });

  it('renders the initial hero stage step family, verb, and tool-call transcript', () => {
    const root = render(<McpLanding />);
    const firstStep = HERO_STEPS[0];

    assert.ok(root.textContent?.includes(firstStep.family), 'hero stage shows initial step family');
    assert.ok(root.textContent?.includes(`${firstStep.verb}.`), 'hero stage shows initial step verb');
    const transcriptCode = [...root.querySelectorAll('code')].find(
      (el) => el.textContent === firstStep.line,
    );
    assert.ok(transcriptCode, 'hero stage shows initial step tool-call transcript line');
  });
});
