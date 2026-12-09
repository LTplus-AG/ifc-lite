// SPDX-License-Identifier: MPL-2.0

import type { composeIfcx } from '@ifc-lite/ifcx';
import type { IfcxStepHeader } from './ifc5-step-roundtrip.js';

export function validAmbiguousPaths(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((entry) =>
    entry && typeof entry.path === 'string'
    && (entry.name === undefined || typeof entry.name === 'string')
    && (entry.description === undefined || typeof entry.description === 'string')));
}

export function checkAmbiguousPathEdits(header: IfcxStepHeader, composed: ReturnType<typeof composeIfcx>): void {
  for (const { path, name, description } of header.ambiguousPaths ?? []) {
    const attrs = composed.get(path)?.attributes;
    if (attrs?.get('bsi::ifc::prop::Name') !== name || attrs?.get('bsi::ifc::prop::Description') !== description) {
      throw new Error(`Cannot reconcile IFCX attribute edits for chunked STEP entity at "${path}".`);
    }
  }
}
