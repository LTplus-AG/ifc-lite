/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The extension sandbox runtime of `ExtensionHostService` (`host.ts`): how
 * it is constructed, and the `onActivate` handler the host registers with its
 * dispatcher, which re-checks the stored capability grants, activates the
 * extension's sandbox, and records the outcome in the audit log.
 */

import {
  ExtensionRuntime,
  parseCapabilities,
  type AuditLog,
  type ExtensionLoader,
} from '@ifc-lite/extensions';
import type { BimContext } from '@ifc-lite/sdk';
import type { IdbExtensionStorage } from './idb-storage.js';
import { createBimSandboxFactory } from './sandbox-factory.js';

/** The host's sandbox runtime, with the spec's default resource limits. */
export function createHostRuntime(sdk: BimContext): ExtensionRuntime {
  return new ExtensionRuntime({
    factory: createBimSandboxFactory({ sdk }),
    sdk,
    // Spec defaults per RFC §02.5: 64 MiB heap, 5 s sync CPU, 1 MiB
    // stack. The sandbox enforces these via QuickJS setMemoryLimit /
    // setMaxStackSize / setInterruptHandler. Tighter dry-run budgets
    // come from `buildDryRunBudget` when the authoring loop spins up
    // a transient runtime.
    defaultLimits: {
      memoryBytes: 64 * 1024 * 1024,
      timeoutMs: 5_000,
      maxStackBytes: 1 * 1024 * 1024,
    },
  });
}

/** The host primitives an activation reads and drives. */
export interface ExtensionActivationDeps {
  storage: IdbExtensionStorage;
  loader: ExtensionLoader;
  runtime: ExtensionRuntime;
  audit: AuditLog;
}

/** Activate one installed extension; failures are audited, never thrown. */
export async function activateStoredExtension(deps: ExtensionActivationDeps, id: string): Promise<void> {
  const record = await deps.storage.getExtension(id);
  if (!record) return;
  const grants = parseCapabilities(record.grantedCapabilities);
  if (!grants.ok) {
    console.warn(`[ext-host] Skipping activation of ${id}: invalid stored capabilities.`);
    return;
  }
  const bundle = deps.loader.getBundle(id);
  try {
    await deps.runtime.activate(id, grants.value, bundle);
    deps.audit.append({
      kind: 'activate',
      extensionId: id,
      version: record.version,
    });
  } catch (err) {
    console.error(`[ext-host] Activation of ${id} failed:`, err);
    deps.audit.append({
      kind: 'unhealthy',
      extensionId: id,
      version: record.version,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}
