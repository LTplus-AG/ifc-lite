/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export class SiteContextFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'SiteContextFormatError'; }
}

export function contextObject(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SiteContextFormatError(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function finiteTriplet(value: unknown, name: string): asserts value is [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
    throw new SiteContextFormatError(`${name} must be a finite triplet`);
  }
}
