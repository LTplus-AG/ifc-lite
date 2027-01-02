/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Large-model properties panel performance & parity regressions (#13918):
 * verifies exact parity and deterministic work reductions for multi-selection
 * summarization, property/quantity search folding, and material quantity
 * aggregation.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { IfcParser, ProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { summarizeSelection } from './selectionSummary.js';
import {
  filterPropertySets,
  filterQuantitySets,
  foldPropertySearchText,
  matchesPropertySearch,
} from './propertySearch.js';
import { aggregateQuantitiesFromQsets } from './material-total-quantities.js';
import type { PropertySet, QuantitySet } from './encodingUtils.js';

async function buildWallStore(count: number): Promise<IfcDataStore> {
  const lines: string[] = [
    "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);",
    '#2=IFCUNITASSIGNMENT((#3));',
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ];
  for (let i = 0; i < count; i++) {
    const wall = 101 + i;
    const base = 10_000 + i * 20;
    lines.push(
      `#${wall}=IFCWALL('${String(wall).padStart(22, '0')}',$,'Wall ${i}',$,$,$,$,$,$);`,
      `#${base}=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCTEXT('REF90'),$);`,
      `#${base + 1}=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCTEXT('R${i % 2}'),$);`,
      `#${base + 2}=IFCPROPERTYSET('${String(base).padStart(22, '0')}',$,'Pset_WallCommon',$,(#${base},#${base + 1}));`,
      `#${base + 3}=IFCRELDEFINESBYPROPERTIES('${String(base + 1).padStart(22, '0')}',$,$,$,(#${wall}),#${base + 2});`,
    );
  }
  const step = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
  return new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
}

describe('properties panel large-model performance & parity (#13918)', () => {
  it('summarizeSelection resolves each model source once across large selections with exact output', async () => {
    const store = await buildWallStore(60);
    const refs = Array.from({ length: 60 }, (_, i) => ({ modelId: 'model-a', expressId: 101 + i }));
    const counter = { sourceCalls: 0 };

    const summary = summarizeSelection(
      refs,
      (modelId) => {
        counter.sourceCalls += 1;
        return modelId === 'model-a' ? { store, view: undefined, modelName: 'Architecture' } : null;
      },
      {},
      'en',
    );

    assert.strictEqual(counter.sourceCalls, 1, 'sourceFor cached per modelId instead of called per element');
    assert.strictEqual(summary.total, 60);
    assert.strictEqual(summary.compared, 60);
    assert.strictEqual(summary.elements.length, 50);
    assert.deepEqual(summary.byClass, [{ label: 'IfcWall', count: 60 }]);
    assert.deepEqual(summary.byModel, [{ modelId: 'model-a', label: 'Architecture', count: 60 }]);
    assert.deepEqual(summary.properties, [
      {
        name: 'Pset_WallCommon',
        rows: [
          { name: 'FireRating', value: 'REF90', distinct: 1 },
          { name: 'AcousticRating', value: null, distinct: 2 },
        ],
      },
    ]);
  });

  it('foldPropertySearchText uses single-call ASCII fast path while preserving Unicode folding parity', () => {
    const asciiInput = 'Pset_WallCommon_FireRating';
    const counter = { lowerCalls: 0 };
    const own = Object.getOwnPropertyDescriptor(String.prototype, 'toLocaleLowerCase')!;
    Object.defineProperty(String.prototype, 'toLocaleLowerCase', {
      configurable: true,
      get() {
        counter.lowerCalls += 1;
        return own.value;
      },
    });
    try {
      const folded = foldPropertySearchText(asciiInput);
      assert.strictEqual(folded, asciiInput.toLowerCase());
      assert.strictEqual(counter.lowerCalls, 1, 'ASCII fast path invokes toLocaleLowerCase once, not per char');
    } finally {
      Object.defineProperty(String.prototype, 'toLocaleLowerCase', own);
    }

    // Unicode parity: umlauts, Turkish dotted I (expanding), surrogate pairs.
    for (const sample of ['Trümpler_Übung', 'İstanbul_\u0130', 'Wall 🧱 Block']) {
      const expected = [...sample].map((c) => c.toLocaleLowerCase()).join('');
      assert.strictEqual(foldPropertySearchText(sample), expected);
    }
    assert.strictEqual(matchesPropertySearch('Trümpler', 'TRÜMPLER'), true);
    assert.strictEqual(matchesPropertySearch('Wall', ''), true);

    const psets: PropertySet[] = [
      {
        name: 'Pset_WallCommon',
        properties: [
          { name: 'FireRating', value: 'REF90' },
          { name: 'LoadBearing', value: true },
        ],
      },
      {
        name: 'Pset_Other',
        properties: [{ name: 'Note', value: 'Unrelated' }],
      },
    ];
    const filteredPsets = filterPropertySets(psets, 'ref90', ProjectUnits.empty(), {});
    assert.strictEqual(filteredPsets.length, 1);
    assert.deepEqual(filteredPsets[0].properties.map((p) => p.name), ['FireRating']);

    const qsets: QuantitySet[] = [
      {
        name: 'Qto_WallBaseQuantities',
        quantities: [
          { name: 'NetVolume', value: 12.5, type: QuantityType.Volume },
          { name: 'Length', value: 4, type: QuantityType.Length },
        ],
      },
    ];
    const filteredQsets = filterQuantitySets(qsets, 'netvolume', ProjectUnits.empty(), {}, 'en');
    assert.strictEqual(filteredQsets.length, 1);
    assert.deepEqual(filteredQsets[0].quantities.map((q) => q.name), ['NetVolume']);
  });

  it('aggregateQuantitiesFromQsets preserves candidate priority, last-wins duplicates, and deny list', () => {
    assert.deepEqual(aggregateQuantitiesFromQsets([]), {
      volume: undefined,
      area: undefined,
      weight: undefined,
    });

    // Duplicate candidate names: last value for the winning priority rank wins.
    const dupCandidate = aggregateQuantitiesFromQsets([
      {
        quantities: [
          { name: 'GrossVolume', type: QuantityType.Volume, value: 99 },
          { name: 'NetVolume', type: QuantityType.Volume, value: 10 },
          { name: 'GrossVolume', type: QuantityType.Volume, value: 88 },
          { name: 'NETVOLUME', type: QuantityType.Volume, value: 15 },
        ],
      },
    ]);
    assert.strictEqual(dupCandidate.volume, 15);

    // Duplicate fallback names + CrossSectionArea deny list + zero value preserved.
    const dupFallback = aggregateQuantitiesFromQsets([
      {
        quantities: [
          { name: 'CrossSectionArea', type: QuantityType.Area, value: 0.2 },
          { name: 'ZArea', type: QuantityType.Area, value: 50 },
          { name: 'AArea', type: QuantityType.Area, value: 12 },
          { name: 'aarea', type: QuantityType.Area, value: 0 },
          { name: 'CustomMass', type: QuantityType.Weight, value: 42 },
        ],
      },
    ]);
    assert.strictEqual(dupFallback.area, 0);
    assert.strictEqual(dupFallback.weight, 42);
  });
});
