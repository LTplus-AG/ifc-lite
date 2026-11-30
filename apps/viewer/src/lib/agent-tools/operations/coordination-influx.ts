/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { JSONSchemaType } from 'ajv';
import { readInfluxConfig } from '@/lib/influx/config';
import { loadInfluxReadings } from '@/lib/influx/load-readings';
import { influxMatchKey, influxTargets } from '@/lib/influx/targets';
import { matchInfluxSeries } from '@ifc-lite/flow-nodes/influx';
import { useViewerStore } from '@/store';
import { emptySchema } from './contract';
import { coordination } from './coordination-common';
import { stale } from './refusals';
const instant = { type: 'string', maxLength: 64, nullable: true } as const;
const querySchema: JSONSchemaType<{ value: string; start?: string; end?: string }> = { type: 'object', properties: { value: { type: 'string', maxLength: 1000000 }, start: instant, end: instant }, required: ['value'], additionalProperties: false };
export const coordinationInfluxOperations = [
  coordination('influx.read', 'Read saved connection selection and native IFC sensor targets. Authentication token is never returned.', ['read'], emptySchema, () => ({ configuration: readInfluxConfig(), targets: influxTargets(useViewerStore.getState()) })),
  coordination<{ value: string; start?: string; end?: string }>('influx.query', 'Query the saved InfluxDB selection with a supplied ephemeral token. Optional start and end (RFC 3339 with seconds and offset) select an absolute range; without them the last 60 minutes are read. Native provider enforces a 10000 sample bound; returns terminal readings and model matches. Token is not persisted.', ['read', 'network'], querySchema, async (i, c) => {
    const state = useViewerStore.getState(), models = state.models, version = state.mutationVersion;
    const config = readInfluxConfig(); c.checkpoint?.(); const readings = await loadInfluxReadings(config, i.value, c.signal ?? new AbortController().signal, { start: i.start, end: i.end }); c.checkpoint?.();
    const live = useViewerStore.getState();
    if (live.models !== models || live.mutationVersion !== version) throw stale('Sensor target models changed during retrieval.');
    return { readings, joined: matchInfluxSeries(readings.latest, influxTargets(live), influxMatchKey(config.matchAttribute)) };
  }),
];
