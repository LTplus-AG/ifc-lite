/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { NamespaceSchema } from './bridge-schema.js';

export function buildIdsNamespace(): NamespaceSchema {
  return {
    name: 'ids',
    doc: 'Validate IDS XML against the active model',
    permission: 'model',
    methods: [{
      name: 'validate',
      doc: 'Check IDS XML against the active model, including pending edits. Returns counts and failing entity details.',
      args: ['string'],
      paramNames: ['idsXml'],
      tsReturn: "Promise<Omit<BimIds.IDSValidationReport, 'timestamp'> & { timestamp: string }>",
      returns: 'value',
      call: async (sdk, [xml], { hostSignal }) => {
        if (typeof xml !== 'string') throw new TypeError('Expected IDS XML text');
        const report = await sdk.ids.validateModel(xml, hostSignal);
        return { ...report, timestamp: report.timestamp.toISOString() };
      },
    }],
  };
}
