/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The model revision context a result or mapping was produced against: the
 * semantic revision associations in force and the loaded model sources. Any
 * change (re-association, reload, a different file) makes it historical.
 */
export interface RevisionPin {
  capturedAt: string;
  associations: Array<{ revision: string; modelId: string; modelName: string; fingerprint: string | null }>;
  models: Array<{ id: string; fingerprint: string | null }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFingerprint(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

export function decodeRevisionPin(value: unknown): RevisionPin | null {
  if (!isRecord(value)) return null;
  if (typeof value.capturedAt !== 'string' || !Array.isArray(value.associations) || !Array.isArray(value.models)
    || value.associations.length > 1000 || value.models.length > 1000) return null;

  const associations: RevisionPin['associations'] = [];
  for (const item of value.associations) {
    if (!isRecord(item) || typeof item.revision !== 'string' || typeof item.modelId !== 'string'
      || typeof item.modelName !== 'string' || !isFingerprint(item.fingerprint)) return null;
    associations.push({
      revision: item.revision,
      modelId: item.modelId,
      modelName: item.modelName,
      fingerprint: item.fingerprint,
    });
  }

  const models: RevisionPin['models'] = [];
  for (const item of value.models) {
    if (!isRecord(item) || typeof item.id !== 'string' || !isFingerprint(item.fingerprint)) return null;
    models.push({ id: item.id, fingerprint: item.fingerprint });
  }

  return { capturedAt: value.capturedAt, associations, models };
}
