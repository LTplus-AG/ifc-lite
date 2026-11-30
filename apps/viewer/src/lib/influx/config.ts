/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { containsInfluxToken, queryRequest, type InfluxSelection } from '@ifc-lite/flow-nodes/influx';

export const INFLUX_CONFIG_KEY = 'ifc-lite.influx.experimental.v1';
/** IFC attribute the series tag is compared with. */
export const MATCH_ATTRIBUTES = ['GlobalId', 'Name'] as const;
export type MatchAttribute = (typeof MATCH_ATTRIBUTES)[number];
export const DEFAULT_INFLUX_CONFIG = {
  url: '', org: '', bucket: '', measurement: '', field: '', guidTag: 'ifc_guid', matchAttribute: 'GlobalId' as MatchAttribute, unit: '',
};
export type InfluxConfig = typeof DEFAULT_INFLUX_CONFIG;
export const configFields = Object.keys(DEFAULT_INFLUX_CONFIG) as Array<keyof InfluxConfig>;
/** Free-text fields; `matchAttribute` is a closed choice. */
export const textConfigFields = configFields.filter((key): key is Exclude<keyof InfluxConfig, 'matchAttribute'> => key !== 'matchAttribute');

/** Whitelist persisted fields; never spread parsed storage into runtime state. */
export function readInfluxConfig(): InfluxConfig {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(INFLUX_CONFIG_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_INFLUX_CONFIG };
    const saved = raw as Record<string, unknown>;
    return Object.fromEntries(configFields.map(key => [key, typeof saved[key] === 'string' && (key !== 'matchAttribute' || (MATCH_ATTRIBUTES as readonly string[]).includes(saved[key])) ? saved[key] : DEFAULT_INFLUX_CONFIG[key]])) as InfluxConfig;
  } catch (error) {
    console.warn('InfluxDB configuration unavailable', error instanceof Error ? error.name : 'Storage error');
    return { ...DEFAULT_INFLUX_CONFIG };
  }
}

export function saveInfluxConfig(config: InfluxConfig, token: string): void {
  // Refused connection fields must not overwrite the last usable configuration.
  if (textConfigFields.some(key => containsInfluxToken(config[key], token))) return;
  // Persist only what the query would accept: this refuses URL userinfo, query strings
  // (e.g. `?token=`), fragments and other rejected values in one place.
  if (!isQueryable(config)) return;
  const safe = Object.fromEntries(configFields.map(key => [key, config[key]]));
  localStorage.setItem(INFLUX_CONFIG_KEY, JSON.stringify(safe));
}

function isQueryable(config: InfluxConfig): boolean {
  try { queryRequest(influxSelection(config)); return true; } catch { return false; }
}

/** Optional absolute range as RFC 3339 instants. Empty means the last hour. */
export interface InfluxRange { start?: string; end?: string }

/** Connection fields only: `matchAttribute` is a closed choice that never reaches the query or its token scan. */
export function influxSelection(config: InfluxConfig, range: InfluxRange = {}): InfluxSelection {
  const { url, org, bucket, measurement, field, guidTag, unit } = config;
  return { url, org, bucket, measurement, field, guidTag, unit, ...(range.start !== undefined || range.end !== undefined ? range : { minutes: 60 }), maxSamples: 10000 };
}
