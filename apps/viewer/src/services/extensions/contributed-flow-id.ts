/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Prefix that marks a flow document id as extension-owned, read-only. */
export const CONTRIBUTED_FLOW_PREFIX = 'ext:';

export function contributedFlowId(extensionId: string, graphId: string): string {
  return `${CONTRIBUTED_FLOW_PREFIX}${extensionId}:${graphId}`;
}

export function isContributedFlowId(id: string): boolean {
  return id.startsWith(CONTRIBUTED_FLOW_PREFIX);
}
