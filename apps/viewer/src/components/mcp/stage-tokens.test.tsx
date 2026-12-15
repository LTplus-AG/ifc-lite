/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The /mcp playground draws with the fixed Stage tokens (`stage.css`,
 * #13381): its chrome reads `stage-*` utilities and `var(--stage-*)`, never
 * raw white/black/red/orange classes or hex. Those raw classes either tripped
 * the drift scanner or, like `bg-white`, were repainted by the shell's `.dark`
 * overrides.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { getByokModelsForSource } from '@/lib/llm/models';
import { ToolCallView } from './PlaygroundMessageViews';
import { PlaygroundHeader } from './playground-chat-header';
import type { ChatToolCall } from './playground-conversation';

const RAW_STAGE_CLASS = /(?<![\w-])(?:[\w&>[\]-]+:)*(?:bg|text|border|placeholder:text)-(?:white|black|red-\d{3}|orange-\d{3}|\[#[0-9a-f]{3,8}\])(?![\w-])/i;

function classesUnder(root: ParentNode): string[] {
  return [...root.querySelectorAll('[class]')].map((el) => el.getAttribute('class') ?? '');
}

function assertTokens(el: Element | null | undefined, ...tokens: string[]) {
  assert.ok(el, 'element rendered');
  for (const token of tokens) assert.ok(el.classList.contains(token), `${token} in "${el.getAttribute('class')}"`);
}

function toolCall(isError: boolean): ChatToolCall {
  return {
    id: 'c1',
    name: 'query_entities',
    args: { type: 'IfcWall' },
    startedAt: 0,
    finishedAt: 12,
    result: { text: isError ? 'boom' : 'ok', structured: null, isError, errorCode: isError ? 'E_TEST' : undefined },
  };
}

beforeEach(() => setLocale('en'));
afterEach(() => cleanup());

describe('mcp playground Stage tokens (#13381)', () => {
  it('a finished tool call is framed in the Stage hairline and tagged in the accent; opening it shows Stage wells', () => {
    const root = render(<ToolCallView call={toolCall(false)} showDownload={false} />);
    assertTokens(root.firstElementChild, 'border-stage-fg/10', 'bg-stage-fg/2.5');
    assertTokens([...root.querySelectorAll('span')].find((s) => s.textContent === 'ok'), 'bg-stage-accent/15', 'text-stage-accent', 'tracking-stage-caps-close');
    click(root.querySelector('button')!);
    assert.ok(root.querySelector('pre.bg-stage-shade\\/40, .bg-stage-shade\\/40'), 'expanded arguments sit in a Stage shade well');
    assert.deepEqual(classesUnder(root).filter((c) => RAW_STAGE_CLASS.test(c)), []);
  });

  it('a failed tool call reads in the Stage danger ramp', () => {
    const root = render(<ToolCallView call={toolCall(true)} showDownload={false} />);
    assertTokens(root.firstElementChild, 'border-stage-danger/40', 'bg-stage-danger/4');
    assertTokens([...root.querySelectorAll('span')].find((s) => s.textContent === 'E_TEST'), 'bg-stage-danger/15', 'text-stage-danger-300');
    assert.deepEqual(classesUnder(root).filter((c) => RAW_STAGE_CLASS.test(c)), []);
  });

  it('the key pill is accent with a key and Stage warn without one; it still opens the key modal', () => {
    let opened = 0;
    const models = getByokModelsForSource('anthropic');
    const header = (hasKey: boolean) => (
      <PlaygroundHeader
        hasKey={hasKey}
        maskedKey="sk-…abcd"
        onOpenKeyModal={() => { opened++; }}
        selectedModel={models[0]?.id ?? ''}
        anthropicModels={models}
        onChangeModel={() => {}}
      />
    );
    const withKey = render(header(true));
    const pill = withKey.querySelector<HTMLButtonElement>('button[aria-label]')!;
    assertTokens(pill, 'border-stage-accent/40', 'text-stage-accent');
    click(pill);
    assert.equal(opened, 1);
    cleanup();
    const noKey = render(header(false));
    assertTokens(noKey.querySelector('button[aria-label]'), 'border-stage-warn/40', 'text-stage-warn-300');
    assert.deepEqual(classesUnder(noKey).filter((c) => RAW_STAGE_CLASS.test(c)), []);
  });
});
