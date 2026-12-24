/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { ProjectUnits, type ResolvedUnit } from '@ifc-lite/parser';
import { cleanup, render } from '@/test/render.js';
import type { ZoneSet } from '@/lib/zones';
import { ZoneVolumeBreakdown } from './ZoneVolumeBreakdown.js';

afterEach(() => { cleanup(); });

const zoneSet: ZoneSet = { id: 'z', name: 'Zones', zones: [], visible: true, createdAt: 0, updatedAt: 0 };
const text = (volume: ResolvedUnit | null) => render(<ZoneVolumeBreakdown zoneSet={zoneSet} globalId={1} quantitySets={[]}
  projectUnits={new ProjectUnits(new Map([['VOLUMEUNIT', volume]]), null, new Set(volume ? [] : ['VOLUMEUNIT']))} unitDisplayOverrides={{}} />).textContent ?? '';

it('#14926 says that declared volumes cannot be split in a volume unit that cannot be read', () => {
  assert.match(text(null), /A unit of the model cannot be read/);
  cleanup();
  assert.doesNotMatch(text({ symbol: 'm³', siScale: 1 }), /cannot be read/);
});
