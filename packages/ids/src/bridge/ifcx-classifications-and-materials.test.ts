/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { buildIfcxDataStore, parseIfcx } from '@ifc-lite/parser';
import { parseIDS, validateIDS } from '../index.js';
import { createDataAccessor } from './data-accessor.js';

function toArrayBuffer(doc: unknown): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(doc));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

const MINIMAL_IFCX_CLASSIFICATION = {
  header: {
    id: 'ifcx-classification-ids',
    ifcxVersion: 'ifcx-alpha',
    dataVersion: '1',
    author: 'test',
    timestamp: '2026-01-01T00:00:00Z',
  },
  imports: [],
  schemas: {},
  data: [
    {
      path: 'wall-1',
      attributes: {
        'bsi::ifc::class': {
          code: 'IfcWall',
          uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
        },
        'bsi::ifc::prop::Name': 'Wall 1',
        'ifclite::classifications': [
          {
            system: 'eBKP-H',
            code: 'C2.1',
            description: 'Exterior wall',
          },
        ],
      },
    },
  ],
};

const MINIMAL_IFCX_MATERIAL = {
  header: {
    id: 'ifcx-material-ids',
    ifcxVersion: 'ifcx-alpha',
    dataVersion: '1',
    author: 'test',
    timestamp: '2026-01-01T00:00:00Z',
  },
  imports: [],
  schemas: {},
  data: [
    {
      path: 'mat-concrete',
      attributes: {
        'bsi::ifc::material': {
          code: 'Concrete',
          uri: 'https://example.org/material/Concrete',
        },
      },
    },
    {
      path: 'wall-1',
      inherits: { material: 'mat-concrete' },
      attributes: {
        'bsi::ifc::class': {
          code: 'IfcWall',
          uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
        },
        'bsi::ifc::prop::Name': 'Wall 1',
      },
    },
  ],
};

function classificationIds(
  system: string,
  code: string,
  cardinality: 'required' | 'prohibited',
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>ifcx-classification</title></info>
  <specifications>
    <specification name="IFCX classification" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <classification cardinality="${cardinality}">
          <system><simpleValue>${system}</simpleValue></system>
          <value><simpleValue>${code}</simpleValue></value>
        </classification>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

function materialIds(materialName: string, cardinality: 'required' | 'prohibited'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>ifcx-material</title></info>
  <specifications>
    <specification name="IFCX material" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <material cardinality="${cardinality}">
          <value><simpleValue>${materialName}</simpleValue></value>
        </material>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

describe('IFCX classifications and material names in IDS validation (#16208)', () => {
  it('resolves ifclite::classifications on an IFCX wall for both required and prohibited IDS rules', async () => {
    const buffer = toArrayBuffer(MINIMAL_IFCX_CLASSIFICATION);
    const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
    const modelInfo = {
      modelId: 'ifcx-cls',
      schemaVersion: store.schemaVersion,
      entityCount: store.entityCount,
    };

    const run = async (ids: string) =>
      (
        await validateIDS(parseIDS(ids), createDataAccessor(store), modelInfo, {
          includePassingEntities: true,
        })
      ).specificationResults[0];

    const requiredMatch = await run(classificationIds('eBKP-H', 'C2.1', 'required'));
    expect(requiredMatch.applicableCount).toBe(1);
    expect(requiredMatch.status).toBe('pass');
    expect(requiredMatch.notEvaluated).toBeUndefined();
    expect(requiredMatch.entityResults[0].requirementResults[0].actualValue).toBe('eBKP-H:C2.1');

    const prohibitedMatch = await run(classificationIds('eBKP-H', 'C2.1', 'prohibited'));
    expect(prohibitedMatch.applicableCount).toBe(1);
    expect(prohibitedMatch.status).toBe('fail');
    expect(prohibitedMatch.notEvaluated).toBeUndefined();
    expect(prohibitedMatch.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(prohibitedMatch.entityResults[0].requirementResults[0].actualValue).toBe('eBKP-H:C2.1');
    expect(prohibitedMatch.entityResults[0].requirementResults[0].failureReason).toBe(
      'Prohibited: found eBKP-H:C2.1',
    );

    const requiredMismatch = await run(classificationIds('eBKP-H', 'C9.9', 'required'));
    expect(requiredMismatch.status).toBe('fail');
    expect(requiredMismatch.notEvaluated).toBeUndefined();
    expect(requiredMismatch.entityResults[0].requirementResults[0].failure?.type).toBe(
      'CLASSIFICATION_VALUE_MISMATCH',
    );

    const prohibitedMismatch = await run(classificationIds('eBKP-H', 'C9.9', 'prohibited'));
    expect(prohibitedMismatch.status).toBe('pass');
    expect(prohibitedMismatch.notEvaluated).toBeUndefined();
  });

  it('resolves IFCX material names from the entity table for both required and prohibited IDS rules', async () => {
    const buffer = toArrayBuffer(MINIMAL_IFCX_MATERIAL);
    const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
    const modelInfo = {
      modelId: 'ifcx-mat',
      schemaVersion: store.schemaVersion,
      entityCount: store.entityCount,
    };

    const run = async (ids: string) =>
      (
        await validateIDS(parseIDS(ids), createDataAccessor(store), modelInfo, {
          includePassingEntities: true,
        })
      ).specificationResults[0];

    const requiredMatch = await run(materialIds('Concrete', 'required'));
    expect(requiredMatch.applicableCount).toBe(1);
    expect(requiredMatch.status).toBe('pass');
    expect(requiredMatch.notEvaluated).toBeUndefined();
    expect(requiredMatch.entityResults[0].requirementResults[0].actualValue).toBe('Concrete');

    const prohibitedMatch = await run(materialIds('Concrete', 'prohibited'));
    expect(prohibitedMatch.applicableCount).toBe(1);
    expect(prohibitedMatch.status).toBe('fail');
    expect(prohibitedMatch.notEvaluated).toBeUndefined();
    expect(prohibitedMatch.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(prohibitedMatch.entityResults[0].requirementResults[0].actualValue).toBe('Concrete');
    expect(prohibitedMatch.entityResults[0].requirementResults[0].failureReason).toBe(
      'Prohibited: found Concrete',
    );

    const requiredMismatch = await run(materialIds('Steel', 'required'));
    expect(requiredMismatch.status).toBe('fail');
    expect(requiredMismatch.notEvaluated).toBeUndefined();
    expect(requiredMismatch.entityResults[0].requirementResults[0].actualValue).toBe('Concrete');
    expect(requiredMismatch.entityResults[0].requirementResults[0].failure?.type).toBe(
      'MATERIAL_VALUE_MISMATCH',
    );

    const prohibitedMismatch = await run(materialIds('Steel', 'prohibited'));
    expect(prohibitedMismatch.status).toBe('pass');
    expect(prohibitedMismatch.notEvaluated).toBeUndefined();
  });
});
