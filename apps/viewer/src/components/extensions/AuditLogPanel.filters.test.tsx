/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createBimContext } from '@ifc-lite/sdk';
import { cleanup, click, render } from '@/test/render.js';
import { setLocale } from '@/i18n';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { ExtensionHostContext } from '@/sdk/extension-host-context.js';
import { AuditLogPanel } from './AuditLogPanel.js';

class StubExtensionHost extends ExtensionHostService {
  constructor() {
    super({
      sdk: createBimContext({
        transport: {
          send: () => Promise.reject(new Error('SDK transport is not exercised by this test')),
          subscribe: () => () => {},
          close: () => {},
        },
      }),
    });
  }

  override async clearPersistedAuditLog(): Promise<void> {}
}

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  cleanup();
});

describe('AuditLogPanel filters', () => {
  it('updates the available audit filters while one extension is selected (#12305)', async () => {
    const host = new StubExtensionHost();
    try {
      const first = 'com.example.audit-a';
      const third = 'com.example.audit-c';
      host.audit.append({ kind: 'install', extensionId: first });
      host.audit.append({ kind: 'install', extensionId: 'com.example.audit-b' });
      const container = render(
        <ExtensionHostContext.Provider value={host}>
          <AuditLogPanel />
        </ExtensionHostContext.Provider>,
      );
      const filterChip = (id: string) => Array.from(container.querySelectorAll('button'))
        .find(button => button.textContent === id);
      const firstChip = filterChip(first);
      assert.ok(firstChip);
      click(firstChip);
      assert.equal(filterChip(third), undefined);

      act(() => { host.audit.append({ kind: 'install', extensionId: third }); });

      assert.ok(filterChip(third));
      assert.match(container.textContent ?? '', /1 of 1 event/);
    } finally {
      cleanup();
      await host.dispose();
    }
  });
});
