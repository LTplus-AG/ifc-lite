// SPDX-License-Identifier: MPL-2.0
export const injectApplyFailure = (page, both) =>
  page.evaluate(async (both) => {
    const api = await import('/src/services/coordination-loader.ts');
    const real = api.coordinationComposition();
    // #13347 Clearing the scene can mount a different composition host.
    // Fail the restore's base-file read regardless of which host owns it.
    const original = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer');
    const read = File.prototype.arrayBuffer;
    window.failedRestoreReads = 0;
    const detach = api.attachCoordinationComposition({
      ...real,
      addIfcxOverlays: (_, options) => {
        options.beforePrimaryReset();
        window.productStore.setState({ models: new Map(), ifcDataStore: null, selectedEntityId: null });
        options.onPrimaryReset();
        if (both) {
          File.prototype.arrayBuffer = function () {
            if (this.name !== 'silencers.ifcx') return read.call(this);
            window.failedRestoreReads++;
            return Promise.reject(new Error('Injected recovery read failure'));
          };
          throw new Error('Injected interruption');
        }
        return Promise.resolve('failed');
      },
    });
    window.detachFault = () => {
      if (both && original) Object.defineProperty(File.prototype, 'arrayBuffer', original);
      else if (both) delete File.prototype.arrayBuffer;
      detach();
    };
  }, both);

// #13347: the first guard runs before loadFile can still refuse.
export async function failUndo(page, panel, reset) {
  await page.evaluate(async (reset) => {
    const api = await import('/src/services/coordination-loader.ts');
    const real = api.coordinationComposition();
    let fail = true;
    window.detachFault = api.attachCoordinationComposition({
      ...real,
      async loadFederatedIfcx(...args) {
        if (!fail) return real.loadFederatedIfcx(...args);
        fail = false;
        args[1]();
        if (reset) {
          window.productStore.setState({ models: new Map(), ifcDataStore: null, selectedEntityId: null });
          args[4].onPrimaryReset();
        } else {
          window.productStore.setState({ loading: true });
          await new Promise(requestAnimationFrame);
          window.productStore.setState({ loading: false });
        }
        return 'failed';
      },
    });
  }, reset);
  await panel.getByText('Undo edit').click();
  await panel.getByText(reset ? 'SPL80-05' : 'Installation failed', { exact: false }).first().waitFor();
  await page.evaluate(() => window.detachFault());
}

// Keep the real loader and parser. Damage only the final byte of the approved overlay.
export async function corruptOverlay(page) {
  await page.evaluate(async () => {
    const api = await import('/src/services/coordination-loader.ts');
    const real = api.coordinationComposition();
    window.productResets = 0;
    window.detachFault = api.attachCoordinationComposition({
      ...real,
      addIfcxOverlays: ([file], options) => real.addIfcxOverlays(
        [new File([file.slice(0, -1), '!'], file.name, { type: file.type })],
        { ...options, onPrimaryReset() {
          window.productResets++;
          options.onPrimaryReset();
        } },
      ),
    });
  });
}
