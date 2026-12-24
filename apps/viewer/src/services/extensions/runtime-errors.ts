/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helpers for turning runtime errors thrown by extension command
 * execution into user-facing messages. The sandbox throws
 * `CapabilityDeniedError` (and friends) by `.name`; we don't want
 * every callsite re-implementing the discrimination, and we want a
 * single place to refine the wording when we revisit copy.
 */

import { featureRefusal } from '@/lib/feature-refusals';
import { refusalFrom, shownRefusal } from '@/lib/refusal';

/** The toast text, in the language the viewer speaks now. */
export function describeRunCommandError(commandId: string, err: unknown): string {
  const denied = err !== null && typeof err === 'object' && 'name' in err && err.name === 'CapabilityDeniedError';
  return shownRefusal(featureRefusal(denied ? 'extension.capabilityDenied' : 'extension.runFailed', { command: commandId, reason: refusalFrom(err) }));
}
