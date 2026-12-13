/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { act } from 'react';
import { cleanup, click, press, render, type } from '@/test/render';
import { useViewerStore } from '@/store';
import { clearApiKeys, clearProvider, updateApiKeys } from '@/services/api-keys';
import { UNCONFIGURED_MODEL_ID, getByokModelsForSource } from '@/lib/llm/models';
import { replaceEvidence, useAssistant } from '@/lib/assistant/conversation';
import { captureEvidence } from '@/lib/assistant/evidence';
import { setAssistantDraft } from '@/lib/assistant/composer-draft';
import { AssistantPanel } from './AssistantPanel';

const initial = useViewerStore.getState();
const initialConversation = useAssistant.getState();
afterEach(() => {
  cleanup();
  clearApiKeys();
  setAssistantDraft('');
  useViewerStore.setState(initial, true);
  useAssistant.setState(initialConversation, true);
});

function composer(model: string) {
  useViewerStore.setState({ chatActiveModel: model });
  replaceEvidence(captureEvidence('clash'));
  const ui = render(<AssistantPanel />);
  const prompt = ui.querySelector<HTMLTextAreaElement>('#assistant-prompt');
  const send = ui.querySelector<HTMLButtonElement>('form button[type="submit"]');
  assert.ok(prompt && send);
  type(prompt, 'Explain these results');
  return { ui, prompt, send };
}

test('a retired model blocks Send and Enter until the user selects an available model (#13468)', () => {
  const { ui, prompt, send } = composer('retired-model');
  const picker = [...ui.querySelectorAll('[role="combobox"]')].find(el => el.textContent === 'Choose AI model');
  assert.ok(picker);
  assert.equal(prompt.getAttribute('aria-describedby'), 'assistant-model-setup');
  assert.equal(send.disabled, true);
  press(prompt, 'Enter');
  assert.equal(useAssistant.getState().error, null);
  assert.equal(useAssistant.getState().messages.length, 0);
  assert.equal(prompt.value, 'Explain these results');
});

test('the assistant guides a first draft through model selection and key setup without submitting it', () => {
  const { ui, prompt, send } = composer(UNCONFIGURED_MODEL_ID);
  const picker = [...ui.querySelectorAll('[role="combobox"]')].find(el => el.textContent === 'Choose AI model');
  assert.ok(picker);
  assert.equal(send.disabled, true);
  press(prompt, 'Enter');
  assert.equal(useAssistant.getState().error, null, 'Enter also waits for a model');

  press(picker, 'ArrowDown');
  const model = getByokModelsForSource('openai')[0];
  const option = [...document.querySelectorAll('[role="option"]')].find(el => el.textContent?.includes(model.name));
  assert.ok(option);
  press(option, 'Enter');
  const add = [...ui.querySelectorAll('button')].find(el => el.textContent === 'Add OpenAI API key');
  assert.ok(add);
  assert.equal(send.disabled, true);
  press(prompt, 'Enter');
  assert.equal(useAssistant.getState().error, null, 'Enter also waits for the selected provider’s key');

  click(add);
  assert.equal(document.querySelector('[role="dialog"] [role="tab"][aria-selected="true"]')?.textContent, 'OpenAI');
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="password"]');
  assert.ok(input);
  const dummy = 'sk-' + 'example'.repeat(5);
  type(input, dummy);
  press(input, 'Enter');
  assert.match(ui.textContent ?? '', /OpenAI API key saved/);
  assert.equal(ui.innerHTML.includes(dummy), false);
  assert.equal(send.disabled, false);
  assert.equal(prompt.value, 'Explain these results');
  assert.equal(useAssistant.getState().status, 'idle');
  assert.equal(useAssistant.getState().messages.length, 0);
});

test('only a saved key for the selected provider enables Send, and removing it preserves the draft', () => {
  updateApiKeys({ openaiKey: 'other-provider' });
  const { ui, prompt, send } = composer(getByokModelsForSource('anthropic')[0].id);
  assert.match(ui.textContent ?? '', /Add Anthropic API key/);
  assert.equal(send.disabled, true);
  act(() => { updateApiKeys({ anthropicKey: 'example' }); });
  assert.equal(send.disabled, false);
  act(() => { clearProvider('anthropic'); });
  assert.equal(send.disabled, true);
  assert.equal(prompt.value, 'Explain these results');
});
