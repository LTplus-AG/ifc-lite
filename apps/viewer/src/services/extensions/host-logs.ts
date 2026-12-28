/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persistence for `ExtensionHostService`'s action and audit logs
 * (`host.ts`): mirror every new event to IndexedDB (and actions into the
 * pattern miner), and hydrate both logs from IndexedDB at startup.
 */

import type { ActionLog, AuditLog, IdleMineScheduler } from '@ifc-lite/extensions';
import type { IdbLogStorage } from './idb-log-storage.js';

export interface HostLogDeps {
  actionLog: ActionLog;
  audit: AuditLog;
  miner: IdleMineScheduler;
  logStorage: IdbLogStorage;
}

/** Subscribe the IndexedDB mirror (and the miner) to new log events. Returns an unsubscribe handle. */
export function persistHostLogs(deps: HostLogDeps): () => void {
  // Pipe every logged action into the miner so the idle timer
  // re-arms as the user works. Also queue for IDB persistence so
  // the log survives reload.
  const offAction = deps.actionLog.subscribe((event) => {
    deps.miner.push(event);
    deps.logStorage.appendAction(event);
  });
  // Mirror audit events to IDB so the audit history survives a
  // reload too — otherwise "Audit log" misleads users.
  const offAudit = deps.audit.subscribe((event) => {
    deps.logStorage.appendAudit(event);
  });
  return () => {
    offAction();
    offAudit();
  };
}

/** Load the persisted logs into memory; a failure leaves them empty. */
export async function hydrateHostLogs(deps: HostLogDeps): Promise<void> {
  // Hydrate logs from IDB before any new events fire so the
  // resumed seq counters start where we left off. Errors here are
  // non-fatal — we just continue with empty in-memory logs.
  try {
    const [priorActions, priorAudit] = await Promise.all([
      deps.logStorage.loadActions(),
      deps.logStorage.loadAudit(),
    ]);
    deps.actionLog.hydrate(priorActions);
    deps.miner.setEvents(priorActions);
    deps.audit.hydrate(priorAudit);
  } catch (err) {
    console.warn('[ext-host] log hydration failed; starting empty:', err);
  }
}
