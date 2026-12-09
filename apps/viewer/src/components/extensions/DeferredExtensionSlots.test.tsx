/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { act } from 'react';
import type { BimContext } from '@ifc-lite/sdk';
import { cleanup, render, waitFor } from '@/test/render';
import { dispatchKeyboardDown, runnableKeyboardBindings } from '@/lib/commands/dispatcher';
import { ExtensionHostService } from '@/services/extensions/host';

it('shows live contributions through the deferred viewer slots and removes them by owner (#12983)', async (t) => {
  const slots = await import('./DeferredExtensionSlots.js').catch(() => null);
  const context = await import('@/sdk/extension-host-context.js').catch(() => null);
  assert.ok(slots && context, 'the viewer mounts deferred extension slots');
  const { DeferredExtensionDockHost, DeferredExtensionKeyboardBindings, DeferredExtensionToolbarSlot } = slots;
  const { ExtensionHostContext } = context;
  const host = new ExtensionHostService({ sdk: {} as BimContext });
  const command = t.mock.method(host, 'runCommand', async () => undefined);
  const ownerA = 'test.slots.first';
  const ownerB = 'test.slots.second';
  const shortcutId = `${ownerB}:test.run`;
  const press = () => dispatchKeyboardDown(new KeyboardEvent('keydown', { key: 'y', altKey: true, shiftKey: true, cancelable: true }));
  const container = render(<ExtensionHostContext.Provider value={host}>
    <DeferredExtensionToolbarSlot slot="toolbar.right" />
    <DeferredExtensionDockHost slot="dock.bottom" />
    <DeferredExtensionKeyboardBindings />
  </ExtensionHostContext.Provider>);
  const button = (title: string) => Array.from(container.querySelectorAll('button'))
    .find((candidate) => candidate.getAttribute('aria-label')?.includes(title));
  const dockTab = () => container.querySelector('[role="tab"]')?.textContent?.trim();

  try {
    assert.equal(button('First tool'), undefined);
    assert.equal(dockTab(), undefined);
    assert.equal(press(), null);
    act(() => {
      host.slotRegistry.register(ownerA, [{ slot: 'toolbar.right', extensionId: ownerA, payload: { command: 'test.run', title: 'First tool' } }]);
      host.slotRegistry.register(ownerB, [
        { slot: 'toolbar.right', extensionId: ownerB, payload: { command: 'test.run', title: 'Second tool' } },
        { slot: 'dock.bottom', extensionId: ownerB, payload: { id: 'output', title: 'Second dock', widget: 'test.json', slot: 'dock.bottom' } },
        { slot: 'keybindings', extensionId: ownerB, payload: { command: 'test.run', key: 'Alt+Shift+Y' } },
      ]);
    });
    await waitFor(() => !!button('First tool') && !!button('Second tool') && dockTab() === 'Second dock'
      && runnableKeyboardBindings().some(({ id }) => id === shortcutId), 'contributions render and the shortcut registers');
    assert.equal(press(), shortcutId);
    assert.equal(command.mock.calls[0]?.arguments[1], ownerB);

    act(() => host.slotRegistry.unregister(ownerA));
    assert.equal(button('First tool'), undefined);
    assert.ok(button('Second tool'));
    act(() => host.slotRegistry.unregister(ownerB));
    assert.equal(button('Second tool'), undefined);
    assert.equal(dockTab(), undefined);
    assert.equal(press(), null);
  } finally {
    cleanup();
    await host.dispose();
  }
});
