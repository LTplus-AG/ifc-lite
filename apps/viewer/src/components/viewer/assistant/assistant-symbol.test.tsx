/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { getPanelDef } from '@/lib/panels/registry';
import { cleanup, render } from '@/test/render.js';
import { SURFACE_COMMANDS } from '../surface-commands.js';
import { AssistantSourceContext } from './assistant-source-context.js';
import { useDeferredAssistantAction } from './DeferredAssistantAction.js';

const drawing = (node: Element | null) => node?.querySelector('svg')?.innerHTML ?? null;
const panelSymbol = (id: 'assistant' | 'bcf') => drawing(render(createElement(getPanelDef(id)!.Icon)));

afterEach(cleanup);

function DiscussIcon() {
  return <>{useDeferredAssistantAction()?.icon}</>;
}

describe('the AI assistant has one symbol, and it is not the issues bubble', () => {
  it('shows the assistant symbol on "Discuss with AI"', () => {
    const shown = drawing(render(<AssistantSourceContext panel="clash"><DiscussIcon /></AssistantSourceContext>));
    assert.notEqual(shown, null);
    assert.equal(shown, panelSymbol('assistant'));
    assert.notEqual(shown, panelSymbol('bcf'));
  });

  for (const id of ['panel:assistant', 'panel:chat']) {
    it(`shows the assistant symbol for ${id} in the command search`, () => {
      const command = SURFACE_COMMANDS.find((entry) => entry.id === id);
      assert.ok(command?.icon);
      assert.equal(drawing(render(createElement(command.icon))), panelSymbol('assistant'));
    });
  }
});
