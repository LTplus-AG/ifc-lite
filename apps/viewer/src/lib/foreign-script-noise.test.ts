/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { persistAnalyticsOptOut } from './analytics-consent.js';
import { beforeSend } from './analytics.js';

// These #4939 fixtures preserve the recorded masked Safari extension frames.
// Test at before_send, where the client-side PostHog frames are still raw.
const maskedFrame = (lineno: number, colno: number) => ({
  platform: 'web:javascript',
  filename: 'webkit-masked-url://hidden/',
  function: '?',
  lineno,
  colno,
  in_app: false,
});

const ISSUE_4939_TAB_ID = {
  type: 'TypeError',
  value: "undefined is not an object (evaluating 'tab.id')",
  mechanism: { handled: false, synthetic: false, type: 'generic' as const },
  stacktrace: { type: 'raw' as const, frames: [maskedFrame(21622, 17)] },
};

const ISSUE_4939_RESPONSE_TYPE = {
  type: 'TypeError',
  value: "undefined is not an object (evaluating 'response.type')",
  mechanism: { handled: false, synthetic: false, type: 'generic' as const },
  stacktrace: { type: 'raw' as const, frames: [maskedFrame(4273, 15)] },
};

const exceptionEvent = (list: unknown[]) => ({
  event: '$exception',
  properties: {
    $exception_list: list,
    $current_url: window.location.href,
    $browser: 'Safari',
  },
});

/** A frame from the viewer's own deployed bundle. */
const appFrame = (fn: string) => ({
  platform: 'web:javascript',
  filename: `${window.location.origin}/assets/index-Cq8s1ktZ.js`,
  function: fn,
  lineno: 412,
  colno: 9,
  in_app: true,
});

describe('foreign-script noise gate through before_send (#4939, #11573)', () => {
  it("drops the recorded 'tab.id' throw from the masked Safari extension script", () => {
    // Fails by assertion when the gate is absent: the exception carries a real
    // frame, so the frameCount === 0 arms in analytics-scrub.ts never fire and
    // `beforeSend` returns the event, which error tracking then files as a
    // viewer bug.
    assert.equal(beforeSend(exceptionEvent([ISSUE_4939_TAB_ID])), null);
  });

  it("drops the sibling 'response.type' throw from the same session", () => {
    assert.equal(beforeSend(exceptionEvent([ISSUE_4939_RESPONSE_TYPE])), null);
  });

  it('drops a multi-entry event when every entry is foreign', () => {
    assert.equal(beforeSend(exceptionEvent([ISSUE_4939_TAB_ID, ISSUE_4939_RESPONSE_TYPE])), null);
  });

  it('keeps a frameless viewer error alongside a framed Safari extension error (#11573)', () => {
    const viewerError = { type: 'Error', value: 'Viewer initialization failed' };
    assert.equal(
      beforeSend(exceptionEvent([viewerError, ISSUE_4939_TAB_ID]))?.event,
      '$exception',
    );
  });

  it('drops the Chromium, Gecko and Safari web-extension schemes too', () => {
    for (const filename of [
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/content.js',
      'moz-extension://11111111-2222-3333-4444-555555555555/inject.js',
      'safari-extension://ABCDEF01-2345-6789/content.js',
      'safari-web-extension://ABCDEF01-2345-6789/content.js',
    ]) {
      const event = exceptionEvent([
        {
          type: 'TypeError',
          value: "undefined is not an object (evaluating 'tab.id')",
          mechanism: { handled: false },
          stacktrace: { type: 'raw', frames: [{ ...maskedFrame(10, 1), filename }] },
        },
      ]);
      assert.equal(beforeSend(event), null, filename);
    }
  });

  it('keeps a throw that has any frame of ours, even under a masked top frame', () => {
    // An extension that breaks the viewer THROUGH our call stack is still ours
    // to see: attribution is per-event, and one app frame disqualifies the drop.
    const mixed = {
      ...ISSUE_4939_TAB_ID,
      stacktrace: {
        type: 'raw' as const,
        frames: [maskedFrame(21622, 17), appFrame('RibbonToolbar')],
      },
    };
    const kept = beforeSend(exceptionEvent([mixed]));
    assert.notEqual(kept, null);
    assert.equal(kept?.event, '$exception');
  });

  it('keeps an identical message thrown from our own bundle', () => {
    // The gate must key on WHO threw, not on the wording — otherwise a real
    // regression in RibbonToolbar or WidgetRenderer would be deleted silently.
    const ours = {
      ...ISSUE_4939_TAB_ID,
      stacktrace: { type: 'raw' as const, frames: [appFrame('WidgetRenderer')] },
    };
    const kept = beforeSend(exceptionEvent([ours]));
    assert.notEqual(kept, null);
    assert.equal(kept?.event, '$exception');
  });

  it('drops an all-foreign parsed stack even for a handled exception (#11573)', () => {
    const foreign = {
      type: 'Error',
      value: 'Na',
      mechanism: { handled: true },
      stacktrace: {
        type: 'raw',
        frames: [
          { filename: 'https://third-party.invalid/widget.js', in_app: true },
          { filename: '//third-party.invalid/assets/index-Cq8s1ktZ.js' },
          { filename: '<anonymous>', abs_path: 'https://third-party.invalid/inject.js' },
        ],
      },
    };
    assert.equal(beforeSend(exceptionEvent([foreign])), null);
  });

  it('keeps stacks with unattributable frames (#11883)', () => {
    for (const frames of [
      [{ filename: '<anonymous>' }],
      [{}],
      [null],
      [maskedFrame(10, 1), { filename: '<anonymous>' }],
      [{ filename: 'data:text/javascript,void 0' }],
      [{ filename: 'blob:https://third-party.invalid/id' }],
      [{ filename: 'chrome-extension:missing-authority' }],
      [{ filename: 'https:relative-script.js' }],
      [{ filename: 'scripts/main.js' }],
    ]) {
      const entry = { type: 'Error', value: 'Viewer initialization failed', stacktrace: { frames } };
      assert.equal(beforeSend(exceptionEvent([entry]))?.event, '$exception', JSON.stringify(frames));
    }
  });

  it('requires the viewer origin to attribute a web URL to a third party (#11883)', (t) => {
    t.mock.getter(window.location, 'origin', () => 'null');
    for (const filename of ['https://third-party.invalid/widget.js', '//third-party.invalid/widget.js']) {
      const entry = { type: 'Error', value: 'Viewer initialization failed', stacktrace: { frames: [{ filename }] } };
      assert.equal(beforeSend(exceptionEvent([entry]))?.event, '$exception', filename);
    }
    assert.equal(beforeSend(exceptionEvent([ISSUE_4939_TAB_ID])), null);
  });

  it('keeps relative bundle paths and same-origin frame URLs (#11573)', () => {
    for (const frame of [
      { filename: '/assets/dpl_preview/worker-x.js' },
      { filename: 'assets/index-Cq8s1ktZ.js' },
      { filename: '<anonymous>', abs_path: `${window.location.origin}/assets/index-Cq8s1ktZ.js` },
      { filename: `${window.location.origin}/src/main.tsx` },
      { filename: maskedFrame(10, 1).filename, abs_path: '/assets/index-Cq8s1ktZ.js' },
      { filename: '/assets/index-Cq8s1ktZ.js', abs_path: maskedFrame(10, 1).filename },
    ]) {
      const entry = { type: 'Error', value: 'Na', stacktrace: { type: 'raw', frames: [frame] } };
      assert.notEqual(beforeSend(exceptionEvent([ISSUE_4939_TAB_ID, entry])), null);
    }
  });

  it('continues dropping viewer exceptions after analytics opt-out (#11573)', () => {
    const event = () => exceptionEvent([{
      ...ISSUE_4939_TAB_ID,
      stacktrace: { type: 'raw', frames: [appFrame('RibbonToolbar')] },
    }]);
    assert.notEqual(beforeSend(event()), null);
    persistAnalyticsOptOut(true);
    try {
      assert.equal(beforeSend(event()), null);
    } finally {
      persistAnalyticsOptOut(false);
    }
  });

  it('keeps a frameless exception — the frameless arms in the scrub own that case', () => {
    // Same #4939 wording with no `stacktrace` at all (the production shape from
    // #1903). An absent stack is not evidence of a foreign script, so this gate
    // must not claim it; a bare "Script error." is deliberately NOT used here
    // because analytics-scrub.ts already drops that one on its own.
    const frameless = {
      type: 'TypeError',
      value: "undefined is not an object (evaluating 'tab.id')",
      mechanism: { handled: false },
    };
    assert.notEqual(beforeSend(exceptionEvent([frameless])), null);
    assert.notEqual(
      beforeSend({ event: '$exception', properties: { $exception_list: [] } }),
      null,
    );
  });

  it('keeps a non-exception event captured while an extension is present', () => {
    assert.notEqual(
      beforeSend({
        event: '$pageview',
        properties: { $exception_list: [ISSUE_4939_TAB_ID] },
      }),
      null,
    );
  });

  it('drops explicitly identified injected wallet-provider errors without viewer frames', () => {
    for (const frames of [undefined, [{ filename: '<anonymous>' }]]) {
      const entry = {
        value: "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
        mechanism: { handled: false },
        ...(frames ? { stacktrace: { frames } } : {}),
      };
      assert.equal(beforeSend(exceptionEvent([entry])), null);
    }
  });

  it('keeps wallet-provider wording when a viewer frame is present', () => {
    const entry = {
      value: "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      mechanism: { handled: false },
      stacktrace: { frames: [{ filename: `${globalThis.location.origin}/assets/index.js` }] },
    };
    assert.notEqual(beforeSend(exceptionEvent([entry])), null);
  });

  it('keeps unrelated anonymous errors and mixed exception lists', () => {
    const anonymous = { value: 'unrelated failure', mechanism: { handled: false }, stacktrace: { frames: [{ filename: '<anonymous>' }] } };
    const wallet = { value: "window.ethereum.selectedAddress = undefined", mechanism: { handled: false } };
    assert.notEqual(beforeSend(exceptionEvent([anonymous])), null);
    assert.notEqual(beforeSend(exceptionEvent([wallet, anonymous])), null);
  });

  it('drops unhandled zaloJSV2 ReferenceErrors without viewer frames (#14074)', () => {
    const cases = [
      { type: 'ReferenceError', value: "Can't find variable: zaloJSV2" },
      { value: "ReferenceError: Can't find variable: zaloJSV2" },
      { type: 'Error', value: "ReferenceError: Can't find variable: zaloJSV2" },
      { type: 'ReferenceError', value: 'zaloJSV2 is not defined' },
      { value: 'ReferenceError: zaloJSV2 is not defined' },
    ];
    for (const shape of cases) {
      for (const frames of [undefined, [], [{ filename: '<anonymous>' }]]) {
        const entry = {
          ...shape,
          mechanism: { handled: false },
          ...(frames ? { stacktrace: { frames } } : {}),
        };
        assert.equal(beforeSend(exceptionEvent([entry])), null, JSON.stringify(entry));
      }
    }
  });

  it('keeps zaloJSV2 ReferenceErrors when a viewer frame is present (#14074)', () => {
    for (const frames of [
      [appFrame('ViewerBootstrap')],
      [{ filename: '<anonymous>' }, appFrame('ViewerBootstrap')],
    ]) {
      const entry = {
        type: 'ReferenceError',
        value: "Can't find variable: zaloJSV2",
        mechanism: { handled: false },
        stacktrace: { frames },
      };
      assert.notEqual(beforeSend(exceptionEvent([entry])), null, JSON.stringify(frames));
    }
  });

  it('keeps handled, mixed, and non-matching zaloJSV2 errors (#14074)', () => {
    const handled = {
      type: 'ReferenceError',
      value: "Can't find variable: zaloJSV2",
      mechanism: { handled: true },
    };
    const handledAnonymous = {
      ...handled,
      stacktrace: { frames: [{ filename: '<anonymous>' }] },
    };
    const zaloUnhandled = {
      type: 'ReferenceError',
      value: "Can't find variable: zaloJSV2",
      mechanism: { handled: false },
    };
    const unrelated = {
      type: 'Error',
      value: 'unrelated failure',
      mechanism: { handled: false },
      stacktrace: { frames: [{ filename: '<anonymous>' }] },
    };
    const nonMatching = [
      { type: 'ReferenceError', value: "Can't find variable: zaloJSV2Extra", mechanism: { handled: false } },
      { type: 'ReferenceError', value: "Viewer failed: Can't find variable: zaloJSV2", mechanism: { handled: false } },
      { type: 'ReferenceError', value: "Can't find variable: zaloJSV2 during load", mechanism: { handled: false } },
      { type: 'ReferenceError', value: "Can't find variable: ZALOJSV2", mechanism: { handled: false } },
      { type: 'TypeError', value: "Can't find variable: zaloJSV2", mechanism: { handled: false } },
    ];

    assert.notEqual(beforeSend(exceptionEvent([handled])), null);
    assert.notEqual(beforeSend(exceptionEvent([handledAnonymous])), null);
    assert.notEqual(beforeSend(exceptionEvent([zaloUnhandled, unrelated])), null);
    for (const entry of nonMatching) {
      assert.notEqual(beforeSend(exceptionEvent([entry])), null, JSON.stringify(entry));
    }
  });

  it('guards wallet and injected host-app globals from entering viewer source', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const root = join(import.meta.dirname, '..');
    const noiseGate = join(import.meta.dirname, 'foreign-script-noise.ts');
    const scan = async (dir: string): Promise<string[]> => {
      const entries = await readdir(dir, { withFileTypes: true });
      return (await Promise.all(entries.map(async (entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return scan(path);
        if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) return [];
        return [path];
      }))).flat();
    };
    const walletGlobals = /window\.(?:ethereum|solana|phantom|tronWeb)\b/i;
    const hostGlobals = /\bzaloJSV2\b/i;
    for (const file of await scan(root)) {
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue;
      const source = await readFile(file, 'utf8');
      assert.doesNotMatch(source, walletGlobals, file);
      if (file !== noiseGate) assert.doesNotMatch(source, hostGlobals, file);
    }
  });
});
