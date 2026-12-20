/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SpaceMouseDriver } from './driver.js';
import type { DriverCamera } from './types.js';

function makeCamera(canvas: HTMLElement): DriverCamera {
  return {
    canvas,
    getPose: () => ({ pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] }),
    setPose: () => {},
    getFov: () => Math.PI / 3,
    setFov: () => {},
    getAspect: () => 16 / 9,
    getBounds: () => null,
    requestRender: () => {},
  };
}

describe('SpaceMouseDriver startup cleanup', () => {
  it('removes pointer listeners if SDK construction throws during connect', async () => {
    const canvas = document.createElement('canvas');
    let added = 0;
    let removed = 0;
    const origAdd = canvas.addEventListener.bind(canvas);
    const origRemove = canvas.removeEventListener.bind(canvas);
    canvas.addEventListener = ((...args: Parameters<HTMLElement['addEventListener']>) => {
      added++;
      return origAdd(...args);
    }) as HTMLElement['addEventListener'];
    canvas.removeEventListener = ((...args: Parameters<HTMLElement['removeEventListener']>) => {
      removed++;
      return origRemove(...args);
    }) as HTMLElement['removeEventListener'];

    class FailingSdk {
      constructor() {
        throw new Error('driver handshake failed');
      }
      connect() {}
      create3dmouse() {}
      delete3dmouse() {}
    }

    const driver = new SpaceMouseDriver(makeCamera(canvas), {
      appName: 'test-viewer',
      loadSdk: async () => ({ default: FailingSdk }),
    });

    const connected = await driver.connect(200);
    assert.equal(connected, false);
    assert.equal(driver.lastError, 'driver handshake failed');
    assert.equal(added, 2);
    assert.equal(removed, 2, 'failed SDK startup must detach canvas pointer listeners');
  });

  it('disposes the SDK session and invalidates late callbacks if lib.connect() throws', async () => {
    const canvas = document.createElement('canvas');
    let added = 0;
    let removed = 0;
    const origAdd = canvas.addEventListener.bind(canvas);
    const origRemove = canvas.removeEventListener.bind(canvas);
    canvas.addEventListener = ((...args: Parameters<HTMLElement['addEventListener']>) => {
      added++;
      return origAdd(...args);
    }) as HTMLElement['addEventListener'];
    canvas.removeEventListener = ((...args: Parameters<HTMLElement['removeEventListener']>) => {
      removed++;
      return origRemove(...args);
    }) as HTMLElement['removeEventListener'];

    let deleted = 0;
    let closed = 0;
    let capturedClient: { on3dmouseCreated?: () => void } | undefined;

    class FailingConnectSdk {
      session = {
        close() {
          closed++;
        },
      };
      constructor(client: object) {
        capturedClient = client as { on3dmouseCreated?: () => void };
      }
      connect() {
        throw new Error('connect failed');
      }
      create3dmouse() {}
      delete3dmouse() {
        deleted++;
      }
    }

    const driver = new SpaceMouseDriver(makeCamera(canvas), {
      appName: 'test-viewer',
      loadSdk: async () => ({ default: FailingConnectSdk }),
    });

    const connected = await driver.connect(200);
    assert.equal(connected, false);
    assert.equal(driver.lastError, 'connect failed');
    assert.equal(added, 2);
    assert.equal(removed, 2);
    assert.equal(deleted, 1, 'failed connect must dispose 3dmouse handle');
    assert.equal(closed, 1, 'failed connect must close SDK session');

    capturedClient?.on3dmouseCreated?.();
    assert.equal(driver.connected, false, 'late callbacks from a failed start must be ignored');
  });

  it('closes session even when delete3dmouse throws, avoids double disposal, and does not settle true if connect throws after on3dmouseCreated', async () => {
    const canvas = document.createElement('canvas');
    let deleteCalls = 0;
    let closeCalls = 0;
    let statusCalls = 0;
    class SyncCreateThenThrowSdk {
      private client: { on3dmouseCreated?: () => void };
      session = {
        close() {
          closeCalls++;
        },
      };
      constructor(client: object) {
        this.client = client as { on3dmouseCreated?: () => void };
      }
      connect() {
        this.client.on3dmouseCreated?.();
        throw new Error('connect failed after sync callback');
      }
      create3dmouse() {}
      delete3dmouse() {
        deleteCalls++;
        throw new Error('delete3dmouse failed');
      }
    }

    const driver = new SpaceMouseDriver(makeCamera(canvas), {
      appName: 'test-viewer',
      loadSdk: async () => ({ default: SyncCreateThenThrowSdk }),
    });
    driver.onStatus = () => { statusCalls++; };

    const connected = await driver.connect(200);
    assert.equal(connected, false, 'connect() must resolve false when lib.connect() throws');
    assert.equal(driver.connected, false);
    assert.equal(driver.lastError, 'connect failed after sync callback');
    assert.equal(statusCalls, 0);
    assert.equal(deleteCalls, 1);
    assert.equal(closeCalls, 1, 'session.close() must still run when delete3dmouse() throws');

    let syncDisconnectDeleteCalls = 0;
    let syncDisconnectCloseCalls = 0;
    let activeDriver: SpaceMouseDriver | undefined;
    class SyncDisconnectThenThrowSdk {
      session = {
        close() {
          syncDisconnectCloseCalls++;
        },
      };
      connect() {
        activeDriver?.disconnect();
        throw new Error('connect failed after disconnect');
      }
      create3dmouse() {}
      delete3dmouse() {
        syncDisconnectDeleteCalls++;
      }
    }

    activeDriver = new SpaceMouseDriver(makeCamera(canvas), {
      appName: 'test-viewer',
      loadSdk: async () => ({ default: SyncDisconnectThenThrowSdk }),
    });
    assert.equal(await activeDriver.connect(200), false);
    assert.equal(syncDisconnectDeleteCalls, 1, 'synchronous disconnect + throw must dispose once');
    assert.equal(syncDisconnectCloseCalls, 1, 'synchronous disconnect + throw must close session once');
  });

  it('rejects non-constructible SDK default exports before attaching canvas listeners', async () => {
    const nonConstructors: ReadonlyArray<() => Promise<{ default: never }>> = [
      async () => JSON.parse('{"default":null}'),
      async () => ({ default: (() => ({})) as never }),
    ];

    for (const malformedLoader of nonConstructors) {
      const canvas = document.createElement('canvas');
      canvas.tabIndex = -1;
      let added = 0;
      const origAdd = canvas.addEventListener.bind(canvas);
      canvas.addEventListener = ((...args: Parameters<HTMLElement['addEventListener']>) => {
        added++;
        return origAdd(...args);
      }) as HTMLElement['addEventListener'];

      const driver = new SpaceMouseDriver(makeCamera(canvas), {
        appName: 'test-viewer',
        loadSdk: malformedLoader,
      });

      const connected = await driver.connect(200);
      assert.equal(connected, false);
      assert.match(driver.lastError ?? '', /no default constructor/);
      assert.equal(added, 0, 'invalid SDK export must fail before attaching listeners');
      assert.equal(canvas.tabIndex, -1, 'invalid SDK export must not mutate canvas tabIndex');
    }
  });

  it('keeps connected session intact and disposable when onStatus throws after synchronous creation', async () => {
    const canvas = document.createElement('canvas');
    let deleteCalls = 0;
    let closeCalls = 0;
    let statusCalls = 0;

    class SyncCreateSdk {
      private client: { on3dmouseCreated?: () => void };
      session = {
        close() {
          closeCalls++;
        },
      };
      constructor(client: object) {
        this.client = client as { on3dmouseCreated?: () => void };
      }
      connect() {
        this.client.on3dmouseCreated?.();
      }
      create3dmouse() {}
      delete3dmouse() {
        deleteCalls++;
      }
    }

    const driver = new SpaceMouseDriver(makeCamera(canvas), {
      appName: 'test-viewer',
      loadSdk: async () => ({ default: SyncCreateSdk }),
    });
    driver.onStatus = () => {
      statusCalls++;
      throw new Error('status listener failed');
    };

    const connected = await driver.connect(200);
    assert.equal(connected, true, 'connect() must resolve true when SDK connects synchronously');
    assert.equal(driver.connected, true, 'throwing onStatus must not reset connected state');
    assert.equal(driver.lastError, undefined, 'throwing onStatus must not record a startup error');
    assert.equal(statusCalls, 1);
    assert.equal(deleteCalls, 0);
    assert.equal(closeCalls, 0);

    driver.disconnect();
    assert.equal(driver.connected, false);
    assert.equal(statusCalls, 2);
    assert.equal(deleteCalls, 1, 'subsequent disconnect() must still dispose the SDK handle');
    assert.equal(closeCalls, 1, 'subsequent disconnect() must still close the SDK session');
  });
});
