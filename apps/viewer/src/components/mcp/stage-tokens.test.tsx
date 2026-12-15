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
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { compile } from 'tailwindcss';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { getByokModelsForSource } from '@/lib/llm/models';
import { McpLanding } from './McpLanding';
import { ToolCallView } from './PlaygroundMessageViews';
import { PlaygroundHeader } from './playground-chat-header';
import { STAGE_NIGHT_HEX } from './use-mcp-page';
import type { ChatToolCall } from './playground-conversation';

/** A raw colour the drift scanner counts: white/black, any palette step, or an arbitrary hex. */
const RAW_COLOUR_CLASS = /(?<![\w-])(?:bg|text|border|ring|fill|stroke|outline|divide|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|\[#[0-9a-f]{3,8}\])(?![\w-])/i;

function assertNoRawColours(root: ParentNode) {
  const raw = [...root.querySelectorAll('[class]')].map((el) => el.getAttribute('class') ?? '').filter((c) => RAW_COLOUR_CLASS.test(c));
  assert.deepEqual(raw, []);
}

function assertTokens(el: Element | null | undefined, ...tokens: string[]) {
  assert.ok(el, 'element rendered');
  for (const token of tokens) assert.ok(el.classList.contains(token), `${token} in "${el.getAttribute('class')}"`);
}

async function assertResolvedStageStyles(root: ParentNode) {
  const stageCss = readFileSync(new URL('./stage.css', import.meta.url), 'utf8');
  const compiler = await compile(`${stageCss}\n@tailwind utilities;`);
  const elements = [...root.querySelectorAll<HTMLElement>('[class], [style]')];
  const utilities = new Set(elements.flatMap((el) => [...el.classList])
    .filter((token) => /(?:^|[-:])stage-/.test(token) && token !== 'mcp-stage'));
  const rules = postcss.parse(compiler.build([...utilities]));
  const variables = new Map<string, string>();
  const selectors = new Set<string>();
  const values = elements.map((el) => el.getAttribute('style') ?? '');
  rules.walkRules((rule) => {
    selectors.add(rule.selector);
    if (rule.selector === '.mcp-stage') {
      rule.walkDecls(/^--stage-/, (decl) => { variables.set(decl.prop, decl.value); });
    }
  });
  rules.walkDecls((decl) => { values.push(decl.value); });

  for (const utility of utilities) {
    const prefix = `.${CSS.escape(utility)}`;
    const emitted = [...selectors].some((selector) => {
      const start = selector.indexOf(prefix);
      return start >= 0 && !/[\w\\-]/.test(selector.charAt(start + prefix.length));
    });
    assert.ok(emitted, `Tailwind emits ${utility}`);
  }
  for (const value of values) {
    for (const [, variable] of value.matchAll(/var\((--stage-[\w-]+)/g)) {
      assert.ok(variables.has(variable), `${variable} resolves within the Stage`);
    }
  }
  assert.equal(variables.get('--stage-night'), STAGE_NIGHT_HEX);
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
  it('a finished tool call is framed in the Stage hairline and tagged in the accent; opening it shows Stage wells', async () => {
    const root = render(<ToolCallView call={toolCall(false)} showDownload={false} />);
    assertTokens(root.firstElementChild, 'border-stage-light/10', 'bg-stage-light/2.5');
    assertTokens([...root.querySelectorAll('span')].find((s) => s.textContent === 'ok'), 'bg-stage-accent/15', 'text-stage-accent', 'tracking-stage-caps-15');
    click(root.querySelector('button')!);
    assert.ok(root.querySelector('.bg-stage-shade\\/40'), 'expanded arguments sit in a Stage shade well');
    assertNoRawColours(root);
    await assertResolvedStageStyles(root);
  });

  it('a failed tool call reads in the Stage danger ramp', async () => {
    const root = render(<ToolCallView call={toolCall(true)} showDownload={false} />);
    assertTokens(root.firstElementChild, 'border-stage-danger/40', 'bg-stage-danger/4');
    assertTokens([...root.querySelectorAll('span')].find((s) => s.textContent === 'E_TEST'), 'bg-stage-danger/15', 'text-stage-danger-300');
    assertNoRawColours(root);
    await assertResolvedStageStyles(root);
  });

  it('the key pill is accent with a key and Stage warn without one; it still opens the key modal', async () => {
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
    await assertResolvedStageStyles(withKey);
    cleanup();
    const noKey = render(header(false));
    assertTokens(noKey.querySelector('button[aria-label]'), 'border-stage-warn/40', 'text-stage-warn-300');
    assertNoRawColours(noKey);
    await assertResolvedStageStyles(noKey);
  });
});

describe('mcp landing Stage tokens (#13381)', () => {
  it('scopes the catalog row divider to the landing Stage in both viewer themes', async () => {
    const html = document.documentElement;
    const wasDark = html.classList.contains('dark');
    try {
      for (const dark of [false, true]) {
        html.classList.toggle('dark', dark);
        const root = render(<McpLanding />);
        assertTokens(root.querySelector('main'), 'mcp-stage');
        assertTokens(root.querySelector('#tools ul'), 'divide-stage-catalog-divider');
        assertNoRawColours(root);
        await assertResolvedStageStyles(root);
        cleanup();
      }
    } finally {
      html.classList.toggle('dark', wasDark);
    }
  });
});
