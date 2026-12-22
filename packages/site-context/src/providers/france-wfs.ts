/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected an IGN WFS object');
  return value as Record<string, unknown>;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseFranceWfsPage(bytes: Uint8Array, pageSize: number) {
  const body = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  const features = body.features;
  const matched = count(body.numberMatched);
  if (body.type !== 'FeatureCollection' ||
      record(record(body.crs).properties).name !== 'urn:ogc:def:crs:EPSG::2154' ||
      !Array.isArray(features) || features.length > pageSize || count(body.numberReturned) !== features.length) {
    throw new Error('Invalid Lambert-93 IGN WFS response');
  }
  const timestamp = typeof body.timeStamp === 'string' ? body.timeStamp : null;
  return { features: features as unknown[], matched, timestamp };
}
