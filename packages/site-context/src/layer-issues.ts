/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Helpers the network-backed layers share for turning failures and terms into issues. */

import type { Attribution } from '@ifc-lite/geodata-ch';
import type { SiteContextIssue, SiteContextLayer } from './types.js';

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A layer that could not be built: no features, one error. */
export function failedLayer(kind: SiteContextLayer['kind'], code: string, message: string): SiteContextLayer {
  return { kind, features: [], attribution: [], issues: [{ code, severity: 'error', message }], complete: false };
}

export function isAbort(err: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (err instanceof Error && err.name === 'AbortError');
}

/** A `terms-unverified` warning for each attribution whose terms could not be read. */
export function termsIssues(attribution: readonly Attribution[]): SiteContextIssue[] {
  return attribution
    .filter((a) => a.termsVerifiedOn === null)
    .map((a) => ({
      code: 'terms-unverified',
      severity: 'warning',
      message: `terms of use for "${a.text}" (${a.datasetId}) are not verified: ${a.restrictions.join('; ')}`,
    }));
}
