/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import type { ReceiptBody } from '../src/types.js';

export const MODEL = new TextEncoder().encode("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;");

export function body(changes: Partial<ReceiptBody> = {}): ReceiptBody {
  return {
    format: 'ifc-certify-receipt/v1', issuer: 'https://certify.ifclite.dev', issuedAt: '2026-12-28T12:00:00.000Z',
    model: { sha256: createHash('sha256').update(MODEL).digest('hex'), bytes: MODEL.length, schema: 'IFC4_ADD2_TC1', declaredSchema: ['IFC4'], headerViewDefinition: 'ReferenceView_V1.2' },
    verdict: 'fail',
    coverage: {
      whereCompiled: 651, whereTotal: 652, skippedRules: ['IfcTransformer.CorrectTypeAssigned'], outOfScope: ['global rules'], checks: { integrity: 'complete' },
      notEvaluated: [], records: 1, fields: 4, whereApplications: 2, whereUnknown: 0, placements: { total: 0, rational: 0, irrational: 0, errors: 0 },
    },
    verifier: {
      engine: 'rattle', rattleIfcCommit: '4cf7173ec75c3cd780f5653ee37256a817b00d3d', manifestSha256: 'a'.repeat(64),
      binarySha256s: { 'ifc-certify': 'b'.repeat(64) }, bundleSha256s: {}, axioms: 0, total: true,
    },
    findingsTotal: 1,
    findings: [{ category: 'entity_rule', rule: 'IfcWall.WR1', check: 'entity-where', message: 'Größe \u20ac \u{1F3E0}', instance: 7, entity: 'IfcWall', byteStart: 10, byteEnd: 20 }],
    ...changes,
  };
}
