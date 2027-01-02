/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The headless backend's `bim.georef` methods: the session's read and write,
 * the IfcSite write, and the doctor. A check of a session with unsaved edits
 * diagnoses the bytes an export would write (re-parsed), so what it reports
 * is what the saved file will say.
 */

import { assertParsedEntities, getModelNotEvaluated, parseModel, type IfcDataStore } from '@ifc-lite/parser';
import type { GeoreferencingSession } from '../session.js';
import type { GeoreferencingBackendMethods } from '../types.js';
import { applyGeorefFixPlan } from './apply.js';
import { checkGeoreferencing } from './check.js';

export interface GeorefBackendDeps {
  session: GeoreferencingSession;
  store: IfcDataStore;
  assertKnownModelId(modelId: string): void;
  hasPendingChanges(): boolean;
  /** The session exported as STEP text, edits included. */
  exportIfc(): string;
}

export function createGeorefBackendMethods(deps: GeorefBackendDeps): GeoreferencingBackendMethods {
  const assert = (modelId?: string) => { if (modelId) deps.assertKnownModelId(modelId); };
  const { session } = deps;
  return {
    get: (m) => { assert(m); return session.get(); },
    write: (request, m) => { assert(m); return session.write(request); },
    writeSite: (input, m) => { assert(m); return session.writeSite(input); },
    async check(options, m) {
      assert(m);
      // `checkGeoreferencing` already validates `store` via `assertParsedEntities`.
      if (!deps.hasPendingChanges()) return checkGeoreferencing(deps.store, options);
      assertParsedEntities(deps.store, 'check');
      const { store } = await parseModel(new TextEncoder().encode(deps.exportIfc()), { disableWorkerScan: true });
      const report = await checkGeoreferencing(store, options, true);
      const baseNotEvaluated = getModelNotEvaluated(deps.store);
      if (baseNotEvaluated.length === 0) return report;
      const seen = new Set<string>();
      const merged = [...baseNotEvaluated, ...(report.notEvaluated ?? [])].filter((entry) => {
        const key = `${entry.expressId ?? 'null'}\0${entry.reason}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return { ...report, notEvaluated: merged };
    },
    fix: (plan, m) => {
      assert(m);
      return applyGeorefFixPlan({
        write: (request) => session.write(request),
        writeSite: (input) => session.writeSite(input),
        validateSite: (input) => session.validateSite(input),
      }, plan);
    },
  };
}
