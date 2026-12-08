/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

interface CopcLodRegistration {
  stop: () => void;
  readDiagnostics?: () => unknown;
}

const running = new Map<number, CopcLodRegistration>();

/** Read-only diagnostic for resident nodes, camera and hierarchy state. */
(globalThis as Record<string, unknown>).__ifc_lite_copc_lod__ = () => {
  const diagnostics: Record<number, unknown> = {};
  for (const [id, { readDiagnostics }] of running) {
    if (readDiagnostics) diagnostics[id] = readDiagnostics();
  }
  return diagnostics;
};

export function registerCopcLodStream(handleId: number, stop: () => void) {
  const registration: CopcLodRegistration = { stop };
  running.set(handleId, registration);
  return {
    unregister() {
      if (running.get(handleId) === registration) running.delete(handleId);
    },
    setDiagnostics(read: () => unknown) {
      registration.readDiagnostics = read;
    },
  };
}

/** Stop a resident stream synchronously when its model is removed. */
export function stopCopcLodStream(handleId: number): void {
  running.get(handleId)?.stop();
}
