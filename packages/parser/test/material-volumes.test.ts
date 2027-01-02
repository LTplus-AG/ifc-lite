/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { QuantityTableBuilder, QuantityType, RelationshipGraphBuilder, RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
    buildMaterialUsageIndex, collectMaterialLeaves, contiguousSourceBytes, EntityExtractor, extractAllMaterialsOnDemand,
    extractMaterialVolumes, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities,
    extractTypeQuantitiesOnDemand, IfcParser, type IfcDataStore, OccurrenceQuantityReadError,
    readCurrentTypeQuantities, resolveAllMaterialDefIds,
} from '../src/index.js';
import { quantitySetInventoryDiffers, readCurrentTypeQuantitiesVisiting } from '../src/current-type-quantities.js';
import { MAX_RELATIONSHIPS, readRelation, resolveCurrentTypeRelationships } from '../src/current-type-relationships.js';
import { hasDanglingDefinedTarget } from '../src/defined-set-order.js';
import { BufferEntitySource } from '../src/entity-source.js';
import { effectiveMetadataRecord, SOURCE_ONLY_VIEW, type MetadataReadView } from '../src/effective-metadata-record.js';
import { materialAssignmentState, materialRecordReader } from '../src/material-overlay.js';
import { selectionEditedRelationshipsForSubject } from '../src/selection-relationship-edits.js';
import { readTypeQuantitiesForElement } from '../src/type-own-quantity-source.js';
import { appendRelatedQuantitySets } from '../src/property-set-merge.js';
import { EMPTY_SOURCE_BYTES } from '../src/source-bytes.js';

function parse(body: string, units = '#3,#4', schema = 'IFC4') {
    return new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${units}));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCMATERIAL('A',$,'Finish');
#12=IFCMATERIAL('B',$,$);
${body}
ENDSEC;
END-ISO-10303-21;`).buffer);
}

/** Point an entity's index ref past the source so its bytes cannot be decoded. */
function corruptEntity(store: IfcDataStore, entityId: number): IfcDataStore {
    const ref = store.entityIndex.byId.get(entityId);
    if (!ref) throw new Error(`Missing EntityRef for #${entityId}`);
    const byId = new Map(store.entityIndex.byId);
    byId.set(entityId, { ...ref, byteOffset: store.source.length + 10, byteLength: 5 });
    return {
        ...store,
        getEntity: id => id === entityId ? null : store.getEntity(id),
        entityIndex: { ...store.entityIndex, byId },
    };
}

/** A view with a quantity base, as the app wires it, so whole-set deletions mask native sets. */
function viewWithQuantities(store: IfcDataStore, typeIds: number[] = []) {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(id => typeIds.includes(id) ? extractTypeEntityOwnQuantities(store, id) : extractQuantitiesOnDemand(store, id));
    return view;
}

function quantities(ids: string) {
    return `#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(${ids}));
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#20);`;
}

const layers = `#31=IFCMATERIALLAYER(#11,50.,$,'Front',$,$,$);
#32=IFCMATERIALLAYER(#12,100.,$,'Core',$,$,$);
#33=IFCMATERIALLAYER(#11,50.,$,'Back',$,$,$);
#34=IFCMATERIALLAYERSET((#31,#32,#33),'Layers',$);
#35=IFCMATERIALLAYERSETUSAGE(#34,.AXIS2.,.POSITIVE.,0.,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#35);`;

const CONSTITUENT_NAMES = ['Skin', 'Core', 'Backing', 'Liner'];

function constituents(...fractions: string[]) {
    return fractions.map((f, i) => `#${40 + i}=IFCMATERIALCONSTITUENT('${CONSTITUENT_NAMES[i] ?? `Part${i}`}',$,#11,${f},$);`).join('\n') + `
#50=IFCMATERIALCONSTITUENTSET('Set',$,(${fractions.map((_, i) => '#' + (40 + i)).join(',')}));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);`;
}

describe('extractMaterialVolumes', () => {
    it('#13363 never assumes cubic metres for a context-dependent project volume unit', async () => {
        const store = await parse(`${layers}
#7=IFCCONTEXTDEPENDENTUNIT(#8,.VOLUMEUNIT.,'local volume');
#8=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`, '#5,#7');
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        }
    });

    // #13363 review 4905356630: an unresolvable unused LENGTHUNIT must not discard a resolved VOLUMEUNIT.
    it('#13363 review 4905356630 keeps resolved project VOLUMEUNIT when unused LENGTHUNIT is unresolvable', async () => {
        const ctxLength = `#7=IFCCONTEXTDEPENDENTUNIT(#8,.LENGTHUNIT.,'local length');
#8=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);`;

        const plain = await parse(`${ctxLength}
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
${quantities('#22')}`, '#7,#4');
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(plain, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([8]);
        }

        const unitlessConstituents = await parse(`${constituents('$', '$')}
${ctxLength}
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,0.125,$);
#63=IFCQUANTITYLENGTH('Width',$,$,0.375,$);
${quantities('#22,#60,#61')}`, '#7,#4');
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(unitlessConstituents, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }

        const layerModel = await parse(`${layers}
${ctxLength}
${quantities('#22')}`, '#7,#4');
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(layerModel, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 4, 2]);
            expect(result.associations[0].shares.every(s => s.width === undefined)).toBe(true);
        }

        const noVolumeUnit = await parse(`${ctxLength}
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
${quantities('#22')}`, '#7');
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(noVolumeUnit, 10, view)).toMatchObject({
                elementVolume: null, volumeSource: null, complete: false,
            });
        }
    });

    it('#13363 ignores a broken area conversion when resolving project volumes and widths', async () => {
        const store = await parse(`${constituents('$', '$')}
#7=IFCCONVERSIONBASEDUNIT($,.AREAUNIT.,'square feet',#999);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,0.125,$);
#63=IFCQUANTITYLENGTH('Width',$,#5,0.375,$);
${quantities('#22,#60,#61')}`, '#5,#4,#7');
        const result = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
    });

    it('keeps repeated layers separate and scales mm independently of the project volume unit', async () => {
        const store = await parse(`${layers}
#37=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#10),#34);
#38=IFCRELASSOCIATESMATERIAL('c',$,$,$,(#10),#12);
#22=IFCQUANTITYVOLUME('GrossVolume',$,$,15.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,$,12.,$);
${quantities('#22,#23')}`);
        const result = extractMaterialVolumes(store, 10);
        expect(result).toMatchObject({ entityId: 10, elementVolume: 12, volumeSource: 'NetVolume', complete: true });
        expect(result.associations.map(a => a.definitionId)).toEqual([35, 34, 12]);
        expect(resolveAllMaterialDefIds(store, 10)).toEqual([35, 34, 12]);
        const [usage, direct, plain] = result.associations;
        expect(usage.shares).toEqual(direct.shares);
        expect(usage.shares.map(s => [s.index, s.materialId, s.memberName, s.width, s.fraction, s.volume])).toEqual([
            [0, 11, 'Front', 0.05, 0.25, 3], [1, 12, 'Core', 0.1, 0.5, 6], [2, 11, 'Back', 0.05, 0.25, 3],
        ]);
        expect(usage.shares.every(s => s.kind === 'layer' && s.fractionSource === 'thickness')).toBe(true);
        expect(plain.shares).toMatchObject([{ kind: 'material', fraction: 1, fractionSource: 'single', volume: 12 }]);
        expect(collectMaterialLeaves(store, 35)).toMatchObject([
            { id: 11, name: 'A', category: 'Finish', weight: 0.5 }, { id: 12, weight: 0.5 },
        ]);
    });

    it('ignores non-length width groups and converts explicit units when weighting the remainder', async () => {
        const store = await parse(`${constituents('0.', '0.25', '$', '$')}
#22=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#64),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#65),'Layer',$,$);
#62=IFCPHYSICALCOMPLEXQUANTITY('Backing',$,(#68,#66),'Layer',$,$);
#63=IFCPHYSICALCOMPLEXQUANTITY('Liner',$,(#67),'Layer',$,$);
#64=IFCQUANTITYLENGTH('Width',$,$,90.,$);
#65=IFCQUANTITYLENGTH('Height',$,$,500.,$);
#66=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#67=IFCQUANTITYLENGTH('Width',$,#5,0.375,$);
#68=IFCQUANTITYAREA('Width',$,$,999.,$);
${quantities('#22,#60,#61,#62,#63')}`);
        const { shares } = extractMaterialVolumes(store, 10).associations[0];
        expect(shares.map(s => [s.width, s.fractionSource, s.fraction, s.volume])).toEqual([
            [0.09, 'fraction', 0, 0], [undefined, 'fraction', 0.25, 2],
            [0.125, 'width-quantity', 0.1875, 1.5], [0.375, 'width-quantity', 0.5625, 4.5],
        ]);
        expect(shares.every(s => s.kind === 'constituent' && s.materialName === 'A')).toBe(true);
    });

    it('keeps widths and fractions local to each occurrence of one shared definition', async () => {
        const store = await parse(`${constituents('$', '$').replace('(#10),#50', '(#10,#13),#50')}
#13=IFCWALL('w2',$,'Other',$,$,$,$,$,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#64=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#63),'Layer',$,$);
#65=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#62),'Layer',$,$);
${quantities('#60,#61')}
#70=IFCELEMENTQUANTITY('q2',$,'Qto_WallBaseQuantities',$,$,(#64,#65));
#71=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#13),#70);`);
        const first = extractMaterialVolumes(store, 10).associations[0];
        const second = extractMaterialVolumes(store, 13).associations[0];
        expect(first.shares.map(s => s.width)).toEqual([0.1, 0.3]);
        expect(second.shares.map(s => s.width)).toEqual([0.3, 0.1]);
        expect(second.shares[0].fraction).toBeCloseTo(0.75);
        expect(first.shares[0].fraction).toBeCloseTo(0.25);
        expect(extractMaterialVolumes(store, 10).associations[0]).toEqual(first);
    });

    it('charges nested members to the native read limit and reports budget refusal even when fractions are explicit', async () => {
        // #13363 code review round 12 finding 2: no-visitor check enforces child budget like the visitor path.
        // Each group alone fits the limit. Their children together exceed it.
        const children = Array(2050).fill('#62').join(',');
        const store = await parse(`${constituents('0.75', '0.25')}
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${children}),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(${children}),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,4.,$);
${quantities('#22,#60,#61')}`);
        const view = new MutablePropertyView(null, 'm');
        const result = extractMaterialVolumes(store, 10, view);
        expect(result.associations[0].shares.map(s => s.fraction)).toEqual([0.75, 0.25]);
        expect(result.associations[0].shares[0].width).toBeUndefined();
        expect(result).toMatchObject({ elementVolume: 4, complete: false });
        // The refused width read keeps the measured volume and reports the gap.
        view.setPositionalAttribute(41, 3, null);
        const refused = extractMaterialVolumes(store, 10, view);
        expect(refused).toMatchObject({ elementVolume: 4, complete: false });
        expect(refused.associations[0].shares.map(s => s.width)).toEqual([undefined, undefined]);
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3ve
    it('leaves a shortfall in explicit fractions unallocated only for volume shares', async () => {
        const store = await parse(`${constituents('0.', '0.25', '0.5').replace('#11,0.5', '#12,0.5')}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const result = extractMaterialVolumes(store, 10);
        expect(result.associations[0].shares.map(s => [s.fraction, s.volume])).toEqual([[0, 0], [0.25, 2], [0.5, 4]]);
        expect(result).toMatchObject({ complete: false, associations: [{ unresolved: true }] });
        expect(collectMaterialLeaves(store, 50).map(m => m.weight)).toEqual([1 / 3, 2 / 3]);
        const over = extractMaterialVolumes(await parse(constituents('0.75', '0.75')), 10);
        expect(over.associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0.5]);
        expect(over.complete).toBe(true);
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3vh
    it('keeps the slot but hides non-material targets from strict shares', async () => {
        const store = await parse(`${layers.replace('#12,100.', '#10,100.')}
${constituents('0.5', '0.5').replace('#11,0.5', '#10,0.5')}
#70=IFCMATERIALLIST((#11,#10));
#71=IFCRELASSOCIATESMATERIAL('list',$,$,$,(#10),#70);
#72=IFCMATERIALPROFILE('Top',$,#10,#74,$,$);
#73=IFCMATERIALPROFILESET('Profiles',$,(#72),$);
#74=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);
#75=IFCRELASSOCIATESMATERIAL('profiles',$,$,$,(#10),#73);`);
        const result = extractMaterialVolumes(store, 10);
        expect(result.complete).toBe(false);
        expect(result.associations).toHaveLength(4);
        for (const { definitionId, shares, unresolved } of result.associations) {
            const index = definitionId === 35 || definitionId === 70 ? 1 : 0;
            expect(unresolved).toBe(true);
            expect(shares[index]).toMatchObject({ index, materialId: null });
            expect(shares[index].materialName).toBeUndefined();
        }
    });

    it('splits equally without widths, normalizes over-allocation and never replaces explicit zeros', async () => {
        const equal = extractMaterialVolumes(await parse(constituents('0.25', '$', '$')), 10);
        expect(equal.associations[0].shares.map(s => [s.fraction, s.fractionSource])).toEqual([
            [0.25, 'fraction'], [0.375, 'equal'], [0.375, 'equal'],
        ]);
        const over = extractMaterialVolumes(await parse(constituents('0.75', '0.75', '$')), 10);
        expect(over.associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0.5, 0]);
        const zero = extractMaterialVolumes(await parse(constituents('0.', '0.')), 10);
        expect(zero.associations[0].shares.map(s => s.fraction)).toEqual([0, 0]);
        expect(zero.complete).toBe(false);
    });

    it('gives equal shares to profiles and lists, with null volumes when measurements are absent', async () => {
        const store = await parse(`#31=IFCMATERIALPROFILE('Top',$,#11,#39,$,$);
#32=IFCMATERIALPROFILE('Bottom',$,#12,#39,$,$);
#33=IFCMATERIALPROFILESET('Profiles',$,(#31,#32),$);
#34=IFCMATERIALPROFILESETUSAGE(#33,$,$);
#35=IFCMATERIALLIST((#11,#12,#11));
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#34);
#37=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#10),#35);
#39=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);`);
        const result = extractMaterialVolumes(store, 10);
        expect(result).toMatchObject({ complete: true, elementVolume: null, volumeSource: null });
        const [profiles, list] = result.associations;
        expect(profiles.shares.map(s => [s.kind, s.memberName, s.fraction])).toEqual([
            ['profile', 'Top', 0.5], ['profile', 'Bottom', 0.5],
        ]);
        expect(list.shares.map(s => s.materialId)).toEqual([11, 12, 11]);
        expect(list.shares.every(s => s.kind === 'list' && s.fraction === 1 / 3)).toBe(true);
        expect([...profiles.shares, ...list.shares].every(s => s.fractionSource === 'equal' && s.volume === null)).toBe(true);
    });

    it('prefers occurrence GrossVolume over type NetVolume, preserves zero and cubes mm when needed', async () => {
        const type = `#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,$,3000000000.,$);
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#31);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#31),#11);`;
        const inherited = extractMaterialVolumes(await parse(type, '#3'), 10);
        expect(inherited).toMatchObject({ volumeSource: 'NetVolume', elementVolume: 3 });
        expect(inherited.associations[0].shares[0].volume).toBe(3);
        const own = extractMaterialVolumes(await parse(`${type}
#22=IFCQUANTITYVOLUME('GrossVolume',$,$,0.,$);
${quantities('#22')}`), 10);
        expect(own).toMatchObject({ volumeSource: 'GrossVolume', elementVolume: 0 });
        expect(own.associations[0].shares[0].volume).toBe(0);
    });

    it('rejects mismatched units and exposes missing records without inventing shares', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#5,5.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        const server = extractMaterialVolumes({ ...store, source: EMPTY_SOURCE_BYTES }, 10);
        expect(server).toMatchObject({ complete: false, associations: [{ definitionId: 35, unresolved: true, shares: [] }] });
        const cycle = await parse(`#31=IFCMATERIALLAYERSETUSAGE(#31,.AXIS2.,.POSITIVE.,0.,$);
#32=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#31);`);
        expect(extractMaterialVolumes(cycle, 10).complete).toBe(false);
    });

    it('retains a layer without an optional Material and flags a broken member reference', async () => {
        const store = await parse(layers.replace('#11,50.', '$,50.').replace('#32,#33', '#32,#999'));
        const result = extractMaterialVolumes(store, 10);
        expect(result.complete).toBe(false);
        expect(result.associations[0]).toMatchObject({
            unresolved: true, shares: [{ materialId: null, memberName: 'Front' }, { materialId: 12 }],
        });
    });

    it('uses current thickness and volume without changing the source result', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view).associations[0].shares[1].width).toBe(0.1);
        view.setPositionalAttribute(3, 2, '.CENTI.');
        view.setPositionalAttribute(32, 1, 300);
        view.setPositionalAttribute(22, 3, 12);
        expect(extractMaterialVolumes(store, 10, view).associations[0].shares[1]).toMatchObject({ width: 3, volume: 9 });
        expect(extractMaterialVolumes(store, 10).associations[0].shares[1]).toMatchObject({ width: 0.1, volume: 4 });
    });
});

describe('material volume resolution and coverage', () => {
    it('includes Start and End sets of a tapered usage in usage leaves/index and marks volumes incomplete (#13363 merge review finding 3)', async () => {
        const store = await parse(`#15=IFCBEAM('beam',$,'TaperedBeam',$,$,$,$,$,$);
#31=IFCMATERIALPROFILE('Start',$,#11,#39,$,$);
#32=IFCMATERIALPROFILE('End',$,#12,#39,$,$);
#33=IFCMATERIALPROFILESET('Start set',$,(#31),$);
#34=IFCMATERIALPROFILESET('End set',$,(#32),$);
#35=IFCMATERIALPROFILESETUSAGETAPERING(#33,$,$,#34,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#15),#35);
#39=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#20=IFCELEMENTQUANTITY('q',$,'Qto_BeamBaseQuantities',$,$,(#22));
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#15),#20);`);
        expect(extractAllMaterialsOnDemand(store, 15)[0].profiles?.map(p => [p.position, p.setName, p.materialName]))
            .toEqual([['Start', 'Start set', 'A'], ['End', 'End set', 'B']]);
        expect(collectMaterialLeaves(store, 35)).toMatchObject([
            { id: 11, name: 'A', weight: 0.5 },
            { id: 12, name: 'B', weight: 0.5 },
        ]);
        const usage = buildMaterialUsageIndex(store);
        expect(usage.get(11)?.entries).toEqual([{ entityId: 15, weight: 0.5 }]);
        expect(usage.get(12)?.entries).toEqual([{ entityId: 15, weight: 0.5 }]);

        // Endpoint profile sets do not define how volume splits along the taper, so volumes report complete: false.
        expect(extractMaterialVolumes(store, 15)).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{
                definitionId: 35,
                unresolved: true,
                shares: [
                    expect.objectContaining({ kind: 'profile', index: 0, memberName: 'Start', materialId: 11, fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                    expect.objectContaining({ kind: 'profile', index: 1, memberName: 'End', materialId: 12, fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                ],
            }],
        });

        const sameMaterial = await parse(`#15=IFCBEAM('beam',$,'TaperedBeam',$,$,$,$,$,$);
#31=IFCMATERIALPROFILE('Start',$,#11,#39,$,$);
#32=IFCMATERIALPROFILE('End',$,#11,#39,$,$);
#33=IFCMATERIALPROFILESET('Start set',$,(#31),$);
#34=IFCMATERIALPROFILESET('End set',$,(#32),$);
#35=IFCMATERIALPROFILESETUSAGETAPERING(#33,$,$,#34,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#15),#35);
#39=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);`);
        expect(collectMaterialLeaves(sameMaterial, 35)).toMatchObject([{ id: 11, name: 'A', weight: 1 }]);
        expect(buildMaterialUsageIndex(sameMaterial).get(11)?.entries).toEqual([{ entityId: 15, weight: 1 }]);
        expect(extractMaterialVolumes(sameMaterial, 15)).toMatchObject({
            complete: false,
            associations: [{ definitionId: 35, unresolved: true }],
        });

        const selfRefEnd = await parse(`#15=IFCBEAM('beam',$,'TaperedBeam',$,$,$,$,$,$);
#31=IFCMATERIALPROFILE('Start',$,#11,#39,$,$);
#33=IFCMATERIALPROFILESET('Start set',$,(#31),$);
#35=IFCMATERIALPROFILESETUSAGETAPERING(#33,$,$,#35,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#15),#35);
#39=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);`);
        expect(collectMaterialLeaves(selfRefEnd, 35)).toMatchObject([{ id: 11, name: 'A', weight: 1 }]);
        expect(buildMaterialUsageIndex(selfRefEnd).get(11)?.entries).toEqual([{ entityId: 15, weight: 1 }]);
        expect(extractMaterialVolumes(selfRefEnd, 15)).toMatchObject({
            complete: false,
            associations: [{ definitionId: 35, unresolved: true }],
        });
    });

    it('resolves direct member and offset material associations including wrapped normalized ratios', async () => {
        const store = await parse(`#31=IFCMATERIALLAYER(#11,50.,$,'SingleLayer',$,$,$);
#32=IFCMATERIALLAYERWITHOFFSETS(#12,75.,$,'OffsetLayer',$,$,$,.AXIS2.,(0.,0.));
#33=IFCMATERIALPROFILE('SingleProfile',$,#11,#39,$,$);
#34=IFCMATERIALPROFILEWITHOFFSETS('OffsetProfile',$,#12,#39,$,$,(0.,0.));
#35=IFCMATERIALCONSTITUENT('SingleConstituent',$,#11,IFCNORMALISEDRATIOMEASURE(0.25),$);
#36=IFCRELASSOCIATESMATERIAL('r1',$,$,$,(#10),#31);
#37=IFCRELASSOCIATESMATERIAL('r2',$,$,$,(#10),#32);
#38=IFCRELASSOCIATESMATERIAL('r3',$,$,$,(#10),#33);
#40=IFCRELASSOCIATESMATERIAL('r4',$,$,$,(#10),#34);
#41=IFCRELASSOCIATESMATERIAL('r5',$,$,$,(#10),#35);
#39=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,20.);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const result = extractMaterialVolumes(store, 10);
        expect(result).toMatchObject({ elementVolume: 8, complete: false });
        expect(result.associations.map((a) => ({
            id: a.definitionId,
            unresolved: a.unresolved,
            share: a.shares[0],
        }))).toEqual([
            { id: 31, unresolved: false, share: expect.objectContaining({ kind: 'layer', memberName: 'SingleLayer', materialId: 11, width: 0.05, fraction: 1, volume: 8 }) },
            { id: 32, unresolved: false, share: expect.objectContaining({ kind: 'layer', memberName: 'OffsetLayer', materialId: 12, width: 0.075, fraction: 1, volume: 8 }) },
            { id: 33, unresolved: false, share: expect.objectContaining({ kind: 'profile', memberName: 'SingleProfile', materialId: 11, fraction: 1, volume: 8 }) },
            { id: 34, unresolved: false, share: expect.objectContaining({ kind: 'profile', memberName: 'OffsetProfile', materialId: 12, fraction: 1, volume: 8 }) },
            { id: 35, unresolved: true, share: expect.objectContaining({ kind: 'constituent', memberName: 'SingleConstituent', materialId: 11, fraction: 0.25, volume: 2 }) },
        ]);
        expect(collectMaterialLeaves(store, 31)).toMatchObject([{ id: 11, name: 'A', weight: 1 }]);
        expect(collectMaterialLeaves(store, 32)).toMatchObject([{ id: 12, name: 'B', weight: 1 }]);
        expect(collectMaterialLeaves(store, 33)).toMatchObject([{ id: 11, name: 'A', weight: 1 }]);
        expect(collectMaterialLeaves(store, 34)).toMatchObject([{ id: 12, name: 'B', weight: 1 }]);
        expect(collectMaterialLeaves(store, 35)).toMatchObject([{ id: 11, name: 'A', weight: 1 }]);
    });

    it('rejects out-of-range constituent fractions as absent in panel/usage and unresolved in strict volumes (#13363 merge review finding 1)', async () => {
        const store = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,IFCNORMALISEDRATIOMEASURE(1.5),$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const panel = extractAllMaterialsOnDemand(store, 10)[0];
        expect(panel.unresolved).toBeUndefined();
        expect(panel.constituents?.map(c => c.fraction)).toEqual([undefined, undefined]);
        const result = extractMaterialVolumes(store, 10);
        expect(result).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{
                definitionId: 50,
                unresolved: true,
                shares: [
                    expect.objectContaining({ materialId: 11, fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                    expect.objectContaining({ materialId: 12, fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                ],
            }],
        });
        expect(collectMaterialLeaves(store, 50).map(l => [l.id, l.weight])).toEqual([[11, 0.5], [12, 0.5]]);

        const bareOutOfRange = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,1.5,$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,IFCNORMALISEDRATIOMEASURE(-0.2),$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const barePanel = extractAllMaterialsOnDemand(bareOutOfRange, 10)[0];
        expect(barePanel.unresolved).toBeUndefined();
        expect(barePanel.constituents?.map(c => c.fraction)).toEqual([undefined, undefined]);
        expect(extractMaterialVolumes(bareOutOfRange, 10)).toMatchObject({
            complete: false,
            associations: [{
                unresolved: true,
                shares: [
                    expect.objectContaining({ fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                    expect.objectContaining({ fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                ],
            }],
        });
        expect(collectMaterialLeaves(bareOutOfRange, 50).map(l => [l.id, l.weight])).toEqual([[11, 0.5], [12, 0.5]]);

        const bounds = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,IFCNORMALISEDRATIOMEASURE(0.),$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,IFCNORMALISEDRATIOMEASURE(1.),$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractAllMaterialsOnDemand(bounds, 10)[0].constituents?.map(c => c.fraction)).toEqual([0, 1]);
        expect(extractMaterialVolumes(bounds, 10)).toMatchObject({
            complete: true,
            associations: [{
                unresolved: false,
                shares: [
                    expect.objectContaining({ fraction: 0, fractionSource: 'fraction', volume: 0 }),
                    expect.objectContaining({ fraction: 1, fractionSource: 'fraction', volume: 8 }),
                ],
            }],
        });
    });

    it('marks present invalid constituent fractions unresolved in strict mode while usage and panel treat them as absent (#13363 merge review round 2 finding 1)', async () => {
        const percentStore = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,70.,$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,30.,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const panelPercent = extractAllMaterialsOnDemand(percentStore, 10)[0];
        expect(panelPercent.unresolved).toBeUndefined();
        expect(panelPercent.constituents?.map(c => c.fraction)).toEqual([undefined, undefined]);
        expect(collectMaterialLeaves(percentStore, 50).map(l => [l.id, l.weight])).toEqual([[11, 0.5], [12, 0.5]]);
        const result = extractMaterialVolumes(percentStore, 10);
        expect(result.elementVolume).toBe(8);
        expect(result.complete).toBe(false);
        expect(result.associations).toHaveLength(1);
        expect(result.associations[0]).toMatchObject({
            definitionId: 50,
            unresolved: true,
        });
        expect(result.associations[0].shares.map(s => [s.materialId, s.fraction, s.fractionSource, s.volume])).toEqual([
            [11, 0.5, 'equal', 4],
            [12, 0.5, 'equal', 4],
        ]);

        const wrappedPercentStore = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,IFCNORMALISEDRATIOMEASURE(70.),$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,IFCNORMALISEDRATIOMEASURE(30.),$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const panelWrapped = extractAllMaterialsOnDemand(wrappedPercentStore, 10)[0];
        expect(panelWrapped.unresolved).toBeUndefined();
        expect(panelWrapped.constituents?.map(c => c.fraction)).toEqual([undefined, undefined]);
        expect(collectMaterialLeaves(wrappedPercentStore, 50).map(l => [l.id, l.weight])).toEqual([[11, 0.5], [12, 0.5]]);
        expect(extractMaterialVolumes(wrappedPercentStore, 10)).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{ definitionId: 50, unresolved: true }],
        });

        const nonNumericStore = await parse(`#40=IFCMATERIALCONSTITUENT('First',$,#11,'bad',$);
#41=IFCMATERIALCONSTITUENT('Second',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const panelNonNumeric = extractAllMaterialsOnDemand(nonNumericStore, 10)[0];
        expect(panelNonNumeric.unresolved).toBeUndefined();
        expect(panelNonNumeric.constituents?.map(c => c.fraction)).toEqual([undefined, undefined]);
        expect(collectMaterialLeaves(nonNumericStore, 50).map(l => [l.id, l.weight])).toEqual([[11, 0.5], [12, 0.5]]);
        expect(extractMaterialVolumes(nonNumericStore, 10)).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{ definitionId: 50, unresolved: true }],
        });
    });

    it('resolves a single zero-thickness layer to full share while refusing multiple zero-thickness layers (#13363 merge review finding 2)', async () => {
        const directLayer = await parse(`#31=IFCMATERIALLAYER(#11,0.,$,'Membrane',$,$,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#31);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(directLayer, 10)).toMatchObject({
            elementVolume: 8,
            complete: true,
            associations: [{
                definitionId: 31,
                unresolved: false,
                shares: [expect.objectContaining({
                    kind: 'layer',
                    memberName: 'Membrane',
                    materialId: 11,
                    fraction: 1,
                    fractionSource: 'single',
                    width: 0,
                    volume: 8,
                })],
            }],
        });

        const directOffsets = await parse(`#32=IFCMATERIALLAYERWITHOFFSETS(#12,0.,$,'MembraneOffset',$,$,$,.AXIS2.,(0.,0.));
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#32);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(directOffsets, 10)).toMatchObject({
            elementVolume: 8,
            complete: true,
            associations: [{
                definitionId: 32,
                unresolved: false,
                shares: [expect.objectContaining({
                    kind: 'layer',
                    memberName: 'MembraneOffset',
                    materialId: 12,
                    fraction: 1,
                    fractionSource: 'single',
                    width: 0,
                    volume: 8,
                })],
            }],
        });

        const singleSet = await parse(`#31=IFCMATERIALLAYER(#11,0.,$,'Membrane',$,$,$);
#33=IFCMATERIALLAYERSET((#31),'MembraneSet',$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#33);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(singleSet, 10)).toMatchObject({
            elementVolume: 8,
            complete: true,
            associations: [{
                definitionId: 33,
                unresolved: false,
                shares: [expect.objectContaining({
                    kind: 'layer',
                    memberName: 'Membrane',
                    materialId: 11,
                    fraction: 1,
                    fractionSource: 'single',
                    width: 0,
                    volume: 8,
                })],
            }],
        });

        const multiZeroSet = await parse(`#31=IFCMATERIALLAYER(#11,0.,$,'MembraneA',$,$,$);
#32=IFCMATERIALLAYER(#12,0.,$,'MembraneB',$,$,$);
#33=IFCMATERIALLAYERSET((#31,#32),'MembraneSet',$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#33);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(multiZeroSet, 10)).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{
                definitionId: 33,
                unresolved: true,
                shares: [
                    expect.objectContaining({ fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                    expect.objectContaining({ fraction: 0.5, fractionSource: 'equal', volume: 4 }),
                ],
            }],
        });

        const missingThickness = await parse(`#31=IFCMATERIALLAYER(#11,$,$,'Membrane',$,$,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#31);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(missingThickness, 10)).toMatchObject({
            elementVolume: 8,
            complete: false,
            associations: [{ definitionId: 31, unresolved: true }],
        });
    });

    it('shares the Layer width rule between panel and volumes (#13363 merge review finding 4)', async () => {
        const layerThickness = await parse(`#40=IFCMATERIALCONSTITUENT('Face',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Thickness',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Thickness',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        const panelThickness = extractAllMaterialsOnDemand(layerThickness, 10)[0].constituents?.map(c => c.thickness);
        expect(panelThickness?.[0]).toBeCloseTo(0.1, 12);
        expect(panelThickness?.[1]).toBeCloseTo(0.3, 12);
        const layerResult = extractMaterialVolumes(layerThickness, 10);
        expect(layerResult).toMatchObject({ elementVolume: 8, complete: true, associations: [{ unresolved: false }] });
        const layerShares = layerResult.associations[0].shares;
        expect(layerShares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
        expect(layerShares[0].width).toBeCloseTo(0.1, 12);
        expect(layerShares[1].width).toBeCloseTo(0.3, 12);
        expect(layerShares[0].volume).toBeCloseTo(2, 12);
        expect(layerShares[1].volume).toBeCloseTo(6, 12);

        const claddingWidth = await parse(`#40=IFCMATERIALCONSTITUENT('Face',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#62),'Cladding',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Cladding',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        expect(extractAllMaterialsOnDemand(claddingWidth, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
        const claddingResult = extractMaterialVolumes(claddingWidth, 10);
        expect(claddingResult).toMatchObject({ elementVolume: 8, complete: true, associations: [{ unresolved: false }] });
        expect(claddingResult.associations[0].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
            [undefined, 'equal', 4], [undefined, 'equal', 4],
        ]);

        const dupConstituents = await parse(`#40=IFCMATERIALCONSTITUENT('Face',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Face',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#62),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
${quantities('#22,#60')}`);
        expect(extractAllMaterialsOnDemand(dupConstituents, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
        const dupConstituentsResult = extractMaterialVolumes(dupConstituents, 10);
        expect(dupConstituentsResult).toMatchObject({ elementVolume: 8, complete: true, associations: [{ unresolved: false }] });
        expect(dupConstituentsResult.associations[0].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
            [undefined, 'equal', 4], [undefined, 'equal', 4],
        ]);

        const dupGroupsWithTypeFallback = await parse(`#40=IFCMATERIALCONSTITUENT('Face',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#63),'Layer',$,$);
#64=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#65),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,200.,$);
#65=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_Type',$,$,(#66));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#31);
#66=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#67),'Layer',$,$);
#67=IFCQUANTITYLENGTH('Width',$,$,900.,$);
${quantities('#22,#60,#61,#64')}`);
        const dupGroupPanel = extractAllMaterialsOnDemand(dupGroupsWithTypeFallback, 10)[0].constituents?.map(c => c.thickness);
        expect(dupGroupPanel?.[0]).toBeUndefined();
        expect(dupGroupPanel?.[1]).toBeCloseTo(0.3, 12);
        const dupGroupsResult = extractMaterialVolumes(dupGroupsWithTypeFallback, 10);
        expect(dupGroupsResult).toMatchObject({ elementVolume: 8, complete: false });
        expect(dupGroupsResult.associations[0].shares[0].width).toBeUndefined();
        expect(dupGroupsResult.associations[0].shares[1].width).toBeCloseTo(0.3, 12);
        expect(dupGroupsResult.associations[0].shares.map(s => [s.fractionSource, s.volume])).toEqual([
            ['equal', 4], ['equal', 4],
        ]);

        const dupWidthChildren = await parse(`#40=IFCMATERIALCONSTITUENT('Face',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#62,#63),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#64),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Thickness',$,$,200.,$);
#64=IFCQUANTITYLENGTH('Width',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        const dupChildPanel = extractAllMaterialsOnDemand(dupWidthChildren, 10)[0].constituents?.map(c => c.thickness);
        expect(dupChildPanel?.[0]).toBeUndefined();
        expect(dupChildPanel?.[1]).toBeCloseTo(0.3, 12);
        const dupChildrenResult = extractMaterialVolumes(dupWidthChildren, 10);
        expect(dupChildrenResult).toMatchObject({ elementVolume: 8, complete: false });
        expect(dupChildrenResult.associations[0].shares[0].width).toBeUndefined();
        expect(dupChildrenResult.associations[0].shares[1].width).toBeCloseTo(0.3, 12);
        expect(dupChildrenResult.associations[0].shares.map(s => [s.fractionSource, s.volume])).toEqual([
            ['equal', 4], ['equal', 4],
        ]);

        const materialNameFallback = await parse(`#40=IFCMATERIALCONSTITUENT($,$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('A',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('B',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Thickness',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        const fallbackPanel = extractAllMaterialsOnDemand(materialNameFallback, 10)[0].constituents?.map(c => c.thickness);
        expect(fallbackPanel?.[0]).toBeCloseTo(0.1, 12);
        expect(fallbackPanel?.[1]).toBeCloseTo(0.3, 12);
        const fallbackResult = extractMaterialVolumes(materialNameFallback, 10);
        expect(fallbackResult).toMatchObject({ elementVolume: 8, complete: true, associations: [{ unresolved: false }] });
        const fallbackShares = fallbackResult.associations[0].shares;
        expect(fallbackShares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
        expect(fallbackShares[0].width).toBeCloseTo(0.1, 12);
        expect(fallbackShares[1].width).toBeCloseTo(0.3, 12);
        expect(fallbackShares[0].volume).toBeCloseTo(2, 12);
        expect(fallbackShares[1].volume).toBeCloseTo(6, 12);

        const emptyComplexName = await parse(`#40=IFCMATERIALCONSTITUENT('',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        expect(extractAllMaterialsOnDemand(emptyComplexName, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
        const emptyNameResult = extractMaterialVolumes(emptyComplexName, 10);
        expect(emptyNameResult).toMatchObject({ elementVolume: 8, complete: true, associations: [{ unresolved: false }] });
        expect(emptyNameResult.associations[0].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
            [undefined, 'equal', 4], [undefined, 'equal', 4],
        ]);
    });

    it('dedupes repeated visits to the same Layer complex quantity entity across sets (#13363 merge review round 2 finding 2)', async () => {
        const sharedComplex = `#40=IFCMATERIALCONSTITUENT('Brick',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#45=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#46=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#45);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#50=IFCPHYSICALCOMPLEXQUANTITY('Brick',$,(#52),'Layer',$,$);
#51=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#53),'Layer',$,$);
#52=IFCQUANTITYLENGTH('Width',$,#5,0.2,$);
#53=IFCQUANTITYLENGTH('Width',$,#5,0.6,$);`;

        const acrossSets = await parse(`${sharedComplex}
#20=IFCELEMENTQUANTITY('q1',$,'Qto_One',$,$,(#22,#50));
#21=IFCRELDEFINESBYPROPERTIES('r1',$,$,$,(#10),#20);
#23=IFCELEMENTQUANTITY('q2',$,'Qto_Two',$,$,(#50,#51));
#24=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#23);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(acrossSets, 10, view);
            expect(result.elementVolume).toBe(8);
            expect(result.complete).toBe(true);
            expect(result.associations).toHaveLength(1);
            expect(result.associations[0].definitionId).toBe(45);
            expect(result.associations[0].unresolved).toBe(false);
            const shares = result.associations[0].shares;
            expect(shares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(shares[0].width).toBeCloseTo(0.2, 12);
            expect(shares[1].width).toBeCloseTo(0.6, 12);
            expect(shares[0].volume).toBeCloseTo(2, 12);
            expect(shares[1].volume).toBeCloseTo(6, 12);
            const panel = extractAllMaterialsOnDemand(acrossSets, 10, view)[0].constituents?.map(c => c.thickness);
            expect(panel?.[0]).toBeCloseTo(0.2, 12);
            expect(panel?.[1]).toBeCloseTo(0.6, 12);
        }

        const acrossTypeSets = await parse(`${sharedComplex}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#20),$,$,$,.STANDARD.);
#31=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#20=IFCELEMENTQUANTITY('q1',$,'Qto_One',$,$,(#22,#50));
#23=IFCELEMENTQUANTITY('q2',$,'Qto_Two',$,$,(#50,#51));
#24=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#30),#23);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(acrossTypeSets, 10, view);
            expect(result.elementVolume).toBe(8);
            expect(result.complete).toBe(true);
            expect(result.associations[0].unresolved).toBe(false);
            const shares = result.associations[0].shares;
            expect(shares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(shares[0].width).toBeCloseTo(0.2, 12);
            expect(shares[1].width).toBeCloseTo(0.6, 12);
            expect(shares[0].volume).toBeCloseTo(2, 12);
            expect(shares[1].volume).toBeCloseTo(6, 12);
        }

        const repeatedInOneSet = await parse(`${sharedComplex}
#20=IFCELEMENTQUANTITY('q1',$,'Qto_One',$,$,(#22,#50,#50,#51));
#21=IFCRELDEFINESBYPROPERTIES('r1',$,$,$,(#10),#20);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(repeatedInOneSet, 10, view);
            expect(result.complete).toBe(true);
            const shares = result.associations[0].shares;
            expect(shares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(shares[0].width).toBeCloseTo(0.2, 12);
            expect(shares[1].width).toBeCloseTo(0.6, 12);
            expect(shares[0].volume).toBeCloseTo(2, 12);
            expect(shares[1].volume).toBeCloseTo(6, 12);
            const panel = extractAllMaterialsOnDemand(repeatedInOneSet, 10, view)[0].constituents?.map(c => c.thickness);
            expect(panel?.[0]).toBeCloseTo(0.2, 12);
            expect(panel?.[1]).toBeCloseTo(0.6, 12);
        }

        const distinctDuplicates = await parse(`${sharedComplex}
#54=IFCPHYSICALCOMPLEXQUANTITY('Brick',$,(#55),'Layer',$,$);
#55=IFCQUANTITYLENGTH('Width',$,#5,0.4,$);
#20=IFCELEMENTQUANTITY('q1',$,'Qto_One',$,$,(#22,#50));
#21=IFCRELDEFINESBYPROPERTIES('r1',$,$,$,(#10),#20);
#23=IFCELEMENTQUANTITY('q2',$,'Qto_Two',$,$,(#54,#51));
#24=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#23);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(distinctDuplicates, 10, view);
            expect(result.complete).toBe(false);
            expect(result.associations[0].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
                [undefined, 'equal', 4],
                [0.6, 'equal', 4],
            ]);
            const panel = extractAllMaterialsOnDemand(distinctDuplicates, 10, view)[0].constituents?.map(c => c.thickness);
            expect(panel?.[0]).toBeUndefined();
            expect(panel?.[1]).toBeCloseTo(0.6, 12);
        }
    });

    it('counts constituent name uniqueness per definition across multiple associations in volumes and panel (#13363 merge review round 2 finding 3)', async () => {
        const sharedName = await parse(`#13=IFCMATERIAL('Cladding',$,$);
#40=IFCMATERIALCONSTITUENT('Concrete',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#42=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#43=IFCMATERIALCONSTITUENT('Cladding',$,#13,$,$);
#50=IFCMATERIALCONSTITUENTSET('SetA',$,(#40,#41));
#51=IFCMATERIALCONSTITUENTSET('SetB',$,(#42,#43));
#52=IFCRELASSOCIATESMATERIAL('a1',$,$,$,(#10),#50);
#53=IFCRELASSOCIATESMATERIAL('a2',$,$,$,(#10),#51);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Concrete',$,(#63),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Insulation',$,(#64),'Layer',$,$);
#62=IFCPHYSICALCOMPLEXQUANTITY('Cladding',$,(#65),'Layer',$,$);
#63=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#64=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#65=IFCQUANTITYLENGTH('Width',$,$,100.,$);
${quantities('#22,#60,#61,#62')}`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(sharedName, 10, view);
            expect(result.elementVolume).toBe(8);
            expect(result.complete).toBe(true);
            expect(result.associations).toHaveLength(2);
            expect(result.associations.map(a => [a.definitionId, a.unresolved])).toEqual([[50, false], [51, false]]);
            const setA = result.associations[0].shares;
            expect(setA.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(setA[0].width).toBeCloseTo(0.1, 12);
            expect(setA[1].width).toBeCloseTo(0.3, 12);
            expect(setA[0].fraction).toBeCloseTo(0.25, 12);
            expect(setA[1].fraction).toBeCloseTo(0.75, 12);
            expect(setA[0].volume).toBeCloseTo(2, 12);
            expect(setA[1].volume).toBeCloseTo(6, 12);

            const setB = result.associations[1].shares;
            expect(setB.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(setB[0].width).toBeCloseTo(0.3, 12);
            expect(setB[1].width).toBeCloseTo(0.1, 12);
            expect(setB[0].fraction).toBeCloseTo(0.75, 12);
            expect(setB[1].fraction).toBeCloseTo(0.25, 12);
            expect(setB[0].volume).toBeCloseTo(6, 12);
            expect(setB[1].volume).toBeCloseTo(2, 12);

            const panel = extractAllMaterialsOnDemand(sharedName, 10, view);
            expect(panel).toHaveLength(2);
            expect(panel[0].constituents?.[0].thickness).toBeCloseTo(0.1, 12);
            expect(panel[0].constituents?.[1].thickness).toBeCloseTo(0.3, 12);
            expect(panel[1].constituents?.[0].thickness).toBeCloseTo(0.3, 12);
            expect(panel[1].constituents?.[1].thickness).toBeCloseTo(0.1, 12);
        }

        const mixedDuplicate = await parse(`#40=IFCMATERIALCONSTITUENT('Concrete',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#42=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#44=IFCMATERIALCONSTITUENT('Insulation',$,#11,$,$);
#50=IFCMATERIALCONSTITUENTSET('SetA',$,(#40,#41));
#51=IFCMATERIALCONSTITUENTSET('SetC',$,(#42,#44));
#52=IFCRELASSOCIATESMATERIAL('a1',$,$,$,(#10),#50);
#53=IFCRELASSOCIATESMATERIAL('a2',$,$,$,(#10),#51);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Concrete',$,(#63),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Insulation',$,(#64),'Layer',$,$);
#63=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#64=IFCQUANTITYLENGTH('Width',$,$,300.,$);
${quantities('#22,#60,#61')}`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(mixedDuplicate, 10, view);
            expect(result.elementVolume).toBe(8);
            expect(result.complete).toBe(true);
            expect(result.associations[0].shares.map(s => s.fractionSource)).toEqual(['width-quantity', 'width-quantity']);
            expect(result.associations[0].shares[0].volume).toBeCloseTo(2, 12);
            expect(result.associations[0].shares[1].volume).toBeCloseTo(6, 12);
            expect(result.associations[1].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
                [undefined, 'equal', 4],
                [undefined, 'equal', 4],
            ]);
            const panel = extractAllMaterialsOnDemand(mixedDuplicate, 10, view);
            expect(panel[0].constituents?.[0].thickness).toBeCloseTo(0.1, 12);
            expect(panel[0].constituents?.[1].thickness).toBeCloseTo(0.3, 12);
            expect(panel[1].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
        }

        const typeInherited = await parse(`#13=IFCMATERIAL('Cladding',$,$);
#40=IFCMATERIALCONSTITUENT('Concrete',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#42=IFCMATERIALCONSTITUENT('Insulation',$,#12,$,$);
#43=IFCMATERIALCONSTITUENT('Cladding',$,#13,$,$);
#50=IFCMATERIALCONSTITUENTSET('SetA',$,(#40,#41));
#51=IFCMATERIALCONSTITUENTSET('SetB',$,(#42,#43));
#52=IFCRELASSOCIATESMATERIAL('a1',$,$,$,(#10),#50);
#53=IFCRELASSOCIATESMATERIAL('a2',$,$,$,(#10),#51);
#30=IFCWALLTYPE('t',$,'Type',$,$,(#70),$,$,$,.STANDARD.);
#31=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#70=IFCELEMENTQUANTITY('qt',$,'Qto_Type',$,$,(#61));
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Concrete',$,(#63),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Insulation',$,(#64),'Layer',$,$);
#62=IFCPHYSICALCOMPLEXQUANTITY('Cladding',$,(#65),'Layer',$,$);
#63=IFCQUANTITYLENGTH('Width',$,$,100.,$);
#64=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#65=IFCQUANTITYLENGTH('Width',$,$,100.,$);
${quantities('#22,#60,#62')}`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(typeInherited, 10, view);
            expect(result.complete).toBe(true);
            expect(result.associations[0].shares[0].volume).toBeCloseTo(2, 12);
            expect(result.associations[0].shares[1].volume).toBeCloseTo(6, 12);
            expect(result.associations[1].shares[0].volume).toBeCloseTo(6, 12);
            expect(result.associations[1].shares[1].volume).toBeCloseTo(2, 12);
        }
    });

    it('skips a malformed HasQuantities without losing the volume or consuming a width slot', async () => {
        const store = await parse(`${constituents('$', '$')}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,4.,$);
#59=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,$,'Layer',$,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);
${quantities('#22,#59,#60,#61')}`);
        for (const view of [new MutablePropertyView(null, 'm'), null]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ elementVolume: 4, complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([1, 3]);
        }
    });

    it('preserves zero usage weights on overflow while strict shares conserve the volume', async () => {
        const store = await parse(`#31=IFCMATERIALLAYER(#11,1.E308,$,$,$,$,$);
#32=IFCMATERIALLAYER(#12,1.E308,$,$,$,$,$);
#34=IFCMATERIALLAYERSET((#31,#32),'Layers',$);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#34);`);
        expect(collectMaterialLeaves(store, 34).map(m => m.weight)).toEqual([0, 0]);
        expect(extractMaterialVolumes(store, 10).associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0.5]);
    });

    it('flags missing fractions when explicit shares exhaust or exceed the whole', async () => {
        for (const explicit of ['0.5', '0.75']) {
            const result = extractMaterialVolumes(await parse(constituents(explicit, explicit, '$')), 10);
            expect(result.associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0.5, 0]);
            expect(result).toMatchObject({ complete: false, associations: [{ unresolved: true }] });
        }
    });

    it('marks equal layer shares unresolved when no thickness is usable', async () => {
        const store = await parse(layers.replaceAll('50.', '0.').replace('100.', '-1.'));
        const result = extractMaterialVolumes(store, 10);
        expect(result.associations[0].shares.map(s => s.fraction)).toEqual([1 / 3, 1 / 3, 1 / 3]);
        expect(result.associations[0].shares.every(s => s.fractionSource === 'equal')).toBe(true);
        expect(result).toMatchObject({ complete: false, associations: [{ unresolved: true }] });
    });

    it('inherits type widths independently of volume and prefers occurrence widths', async () => {
        const type = `${constituents('$', '$')}
#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#31);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,#5,0.375,$);`;
        const store = await parse(type);
        const volumes = (result: ReturnType<typeof extractMaterialVolumes>) => result.associations[0].shares.map(s => s.volume);
        expect(volumes(extractMaterialVolumes(store, 10))).toEqual([2, 6]);
        const view = new MutablePropertyView(null, 'm');
        view.setPositionalAttribute(62, 3, 375);
        expect(volumes(extractMaterialVolumes(store, 10, view))).toEqual([4, 4]);
        // A complex-only type set linked through IfcRelDefinesByProperties
        // still supplies widths even though the flat reader returns no set.
        const related = type.replace('(#32)', '$').replace('(#33,#60,#61)', '(#60,#61)');
        const own = await parse(`${related}
#35=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#32);
#22=IFCQUANTITYVOLUME('GrossVolume',$,$,12.,$);
${quantities('#22')}`);
        expect(volumes(extractMaterialVolumes(own, 10))).toEqual([3, 9]);
        const reversed = await parse(`${type}
#70=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72),'Layer',$,$);
#71=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#73),'Layer',$,$);
#72=IFCQUANTITYLENGTH('Width',$,$,375.,$);
#73=IFCQUANTITYLENGTH('Width',$,$,125.,$);
${quantities('#71,#70')}`);
        expect(volumes(extractMaterialVolumes(reversed, 10))).toEqual([6, 2]);
    });

    it('keeps source positions when a member slot is unreadable', async () => {
        const result = extractMaterialVolumes(await parse(layers.replace('(#31,#32,#33)', '(#31,$,#33)')), 10);
        expect(result.associations[0]).toMatchObject({ unresolved: true });
        expect(result.associations[0].shares.map(s => [s.index, s.memberName])).toEqual([[0, 'Front'], [2, 'Back']]);
    });

    it('refuses a strict usage that names a bare material instead of a set', async () => {
        const store = await parse(`#35=IFCMATERIALLAYERSETUSAGE(#11,.AXIS2.,.POSITIVE.,0.,$);
#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#35);`);
        expect(extractMaterialVolumes(store, 10)).toMatchObject({ complete: false, associations: [{ unresolved: true, shares: [] }] });
        expect(collectMaterialLeaves(store, 35)).toMatchObject([{ id: 11, weight: 1 }]);
    });

    it('is incomplete while relationship data is still pending', async () => {
        const store = await parse(`#36=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,4.,$);
${quantities('#22')}`);
        expect(extractMaterialVolumes(store, 10).complete).toBe(true);
        expect(extractMaterialVolumes({ ...store, relationshipsPending: true }, 10).complete).toBe(false);
        expect(materialAssignmentState({ ...store, relationshipsPending: true }, 10, SOURCE_ONLY_VIEW).complete).toBe(false);
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3vW
    it('reads edited complex child references and refuses malformed tokens', async () => {
        const store = await parse(`${constituents('$', '$')}
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#64=IFCQUANTITYLENGTH('Height',$,$,3000.,$);
${quantities('#60,#61,#64')}
#25=IFCELEMENTQUANTITY('q2',$,'Qto_Volumes',$,$,(#22));
#26=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#25);`);
        const widths = (view: MutablePropertyView) => extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.width);
        const tokens = new MutablePropertyView(null, 'm');
        expect(widths(tokens)).toEqual([0.125, 0.375]);
        tokens.setPositionalAttribute(60, 2, ['#63']);
        expect(widths(tokens)).toEqual([0.375, 0.375]);
        expect(extractMaterialVolumes(store, 10, tokens).complete).toBe(true);
        tokens.setPositionalAttribute(60, 2, ['#62x']);
        expect(extractMaterialVolumes(store, 10, tokens)).toMatchObject({ elementVolume: 8, complete: false });
        const deleted = viewWithQuantities(store);
        deleted.deleteQuantitySet(10, 'Qto_WallBaseQuantities');
        expect(widths(deleted)).toEqual([undefined, undefined]);
        expect(extractMaterialVolumes(store, 10, deleted)).toMatchObject({ elementVolume: 8 });
    });

    it('refuses duplicate Layer groups for one constituent on occurrence without falling back to the type', async () => {
        const store = await parse(`${constituents('$', '$')}
#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#70,#71));
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#31);
#70=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72),'Layer',$,$);
#71=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#73),'Layer',$,$);
#72=IFCQUANTITYLENGTH('Width',$,$,900.,$);
#73=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,250.,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22,#60,#61')}`);
        const result = extractMaterialVolumes(store, 10);
        expect(result.complete).toBe(false);
        expect(result.associations[0].shares.map(s => [s.width, s.fractionSource, s.volume])).toEqual([
            [undefined, 'equal', 4], [0.3, 'equal', 4],
        ]);
        expect(extractAllMaterialsOnDemand(store, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
    });

    it('flags a strict layer set with one unusable thickness', async () => {
        const result = extractMaterialVolumes(await parse(layers.replace('100.', '$')), 10);
        expect(result.associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0, 0.5]);
        expect(result).toMatchObject({ complete: false, associations: [{ unresolved: true }] });
        expect(collectMaterialLeaves(await parse(layers.replace('100.', '$')), 35).map(m => m.weight)).toEqual([1, 0]);
    });

    it('inherits a type width per constituent name, not for the whole set', async () => {
        const store = await parse(`#40=IFCMATERIALCONSTITUENT('Skin',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('Core',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#60,#61));
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#31);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,900.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#70=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72),'Layer',$,$);
#71=IFCPHYSICALCOMPLEXQUANTITY('Paint',$,(#73),'Layer',$,$);
#72=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#73=IFCQUANTITYLENGTH('Width',$,$,5.,$);
${quantities('#22,#70,#71')}`);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const { shares } = extractMaterialVolumes(store, 10, view).associations[0];
            expect(shares.map(s => s.width)).toEqual([0.125, 0.375]);
            expect(shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    it('applies a journal edit to the occurrence volume and flags a unit it cannot convert', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const view = new MutablePropertyView(null, 'm');
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 12, complete: true });
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume, 'ft³');
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: 8, complete: true });
    });

    // #13363 code review: a journal edit that changes the measure type is refused.
    // An edit naming no unit keeps the native explicit unit, so it still converts.
    it('refuses a journal edit that retypes a quantity and keeps the native unit otherwise', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
${quantities('#22')}`);
        const plain = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const retyped = new MutablePropertyView(null, 'm');
        retyped.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Area);
        expect(extractMaterialVolumes(plain, 10, retyped)).toMatchObject({ elementVolume: null, complete: false });
        const unitless = new MutablePropertyView(null, 'm');
        unitless.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 9e9, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, unitless)).toMatchObject({ elementVolume: 9, complete: true });
        expect(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({ elementVolume: 8, complete: true });
    });

    // #13363 code review: an occurrence read past its limits is reported, not thrown, even with no widths needed.
    it('reports an occurrence quantity read past its limits instead of throwing', async () => {
        const sets = Array.from({ length: 257 }, (_, i) => `#${1000 + i}=IFCELEMENTQUANTITY('q${i}',$,'Set${i}',$,$,(#22));
#${2000 + i}=IFCRELDEFINESBYPROPERTIES('r${i}',$,$,$,(#10),#${1000 + i});`).join('\n');
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${sets}`);
        expect(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({ elementVolume: null, complete: false });
    });

    // #13363 review thread PRRT_kwDOQ3UF-87Dc04W: a quantity set the view attaches is not in the
    // saved occurrence inventory, so a missing volume is reported rather than read as absence.
    it('flags an occurrence whose current quantity set is attached by a view relationship', async () => {
        const store = await parse(layers);
        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, complete: true });
        const volume = view.createEntity('IFCQUANTITYVOLUME', ['NetVolume', null, null, 8, null]).expressId;
        const set = view.createEntity('IFCELEMENTQUANTITY', ['qv', null, 'Qto_WallBaseQuantities', null, null, [volume]]).expressId;
        view.createEntity('IFCRELDEFINESBYPROPERTIES', ['rv', null, null, null, [10], set]);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ complete: false });
    });

    // #13363 PRRT_kwDOQ3UF-87Dc7cN
    it('reports a saved occurrence quantity set detached by deletion or retargeting', async () => {
        const store = await parse(`${layers}
#13=IFCWALL('other',$,'Other',$,$,$,$,$,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const view = new MutablePropertyView(null, 'm');
        const read = () => extractMaterialVolumes(store, 10, view);
        expect(read()).toMatchObject({ elementVolume: 8, complete: true });
        view.setPositionalAttribute(21, 4, [13]);
        expect(read().complete).toBe(false);
        view.setPositionalAttribute(21, 4, [10]);
        expect(read().complete).toBe(true);
        view.deleteEntity(21);
        expect(read().complete).toBe(false);
    });

    it('ignores empty complex quantity names and falls back from empty constituent names to unique material names', async () => {
        const emptyComplex = await parse(`#40=IFCMATERIALCONSTITUENT('',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,3.,$);
${quantities('#22,#60,#61')}`);
        expect(extractAllMaterialsOnDemand(emptyComplex, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, undefined]);
        expect(extractMaterialVolumes(emptyComplex, 10).associations[0].shares.map(s => s.volume)).toEqual([4, 4]);

        const byMaterialName = await parse(`#40=IFCMATERIALCONSTITUENT('',$,#11,$,$);
#41=IFCMATERIALCONSTITUENT('',$,#12,$,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('A',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('B',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,3.,$);
${quantities('#22,#60,#61')}`);
        expect(extractAllMaterialsOnDemand(byMaterialName, 10)[0].constituents?.map(c => c.thickness)).toEqual([0.001, 0.003]);
        expect(extractMaterialVolumes(byMaterialName, 10).associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
    });

    // #13363 code review: explicit fractions that sum to one within rounding are complete in any order.
    it('treats explicit fractions summing to one within rounding as complete', async () => {
        const store = await parse(`#40=IFCMATERIALCONSTITUENT('A',$,#11,0.7,$);
#41=IFCMATERIALCONSTITUENT('B',$,#12,0.2,$);
#42=IFCMATERIALCONSTITUENT('C',$,#11,0.1,$);
#50=IFCMATERIALCONSTITUENTSET('Set',$,(#40,#41,#42));
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#50);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,10.,$);
${quantities('#22')}`);
        const result = extractMaterialVolumes(store, 10);
        expect(result.complete).toBe(true);
        expect(result.associations[0].unresolved).toBe(false);
    });

    // #13363 code review: an alias reads its base's saved sets, so those are not detached.
    it('keeps an alias of an occurrence with saved quantity sets complete', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        expect(extractMaterialVolumes(store, alias, view)).toMatchObject({ elementVolume: 8, complete: true });
    });

    it('flags a material-only view that cannot establish current quantity metadata', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22')}`);
        const view = {
            isDeleted: () => false, getNewEntities: () => [],
            getPositionalMutationsForEntity: (id: number) => id === 32 ? new Map([[1, 300]]) : null,
        };
        const result = extractMaterialVolumes(store, 10, view);
        expect(result.associations[0].shares[1].volume).toBe(6);
        expect(result.complete).toBe(false);
    });

    it('does not infer SI from a source-less table of raw server quantities', async () => {
        const store = await parse('', '#3');
        const table = new QuantityTableBuilder(store.strings);
        table.add({ entityId: 10, qsetName: 'Base', quantityName: 'NetVolume', quantityType: QuantityType.Volume, value: 3e9 });
        const server = { ...store, source: EMPTY_SOURCE_BYTES, quantities: table.build() };
        expect(extractMaterialVolumes(server, 10)).toMatchObject({
            elementVolume: null, volumeSource: null, complete: false, associations: [],
        });
    });
});

describe('shared type quantities', () => {
    const others = [13, 14, 15, 16];
    const ids = [10, ...others];
    const walls = ids.map(id => '#' + id).join(',');
    const model = `${others.map(id => `#${id}=IFCWALL('w${id}',$,'Wall',$,$,$,$,$,$);`).join('\n')}
${constituents('$', '$').replace('(#10),#50', `(${walls}),#50`)}
#31=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(${walls}),#31);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,#5,0.375,$);`;

    it('#13363 retains a type volume unit refusal across a Height edit', async () => {
        const store = await parse(model.replace('#4,8.', '#3,8000000000.').replace('#33,#60', '#33,#64,#60') +
            "\n#64=IFCQUANTITYLENGTH('Height',$,$,3000.,$);");
        const view = viewWithQuantities(store, [31]);
        const before = extractMaterialVolumes(store, 10, view);
        expect(before.elementVolume).toBeNull();
        view.setQuantity(31, 'Qto_WallBaseQuantities', 'Height', 3500, QuantityType.Length);
        expect(extractMaterialVolumes(store, 10, view)).toEqual(before);
    });

    it('#13363 uses the project containing the alias through a storey', async () => {
        const store = await parse(`${spatial}
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,#80);
#83=IFCBUILDINGSTOREY('s',$,'Level',$,$,$,$,$,.ELEMENT.,0.);
#84=IFCRELAGGREGATES('a2',$,$,$,#81,(#83));`);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', ['c', null, null, null, [alias], 83]);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBeCloseTo(8);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(8e9);
    });

    it('#13363 allocates alias volume only to its current type material', async () => {
        const store = await parse(`${model.replace(`(${walls}),#50`, '(#31),#50')}
#90=IFCWALLTYPE('t2',$,'Other',$,$,(#91),$,$,$,.STANDARD.);
#91=IFCELEMENTQUANTITY('qt2',$,'Qto_WallBaseQuantities',$,$,(#92));
#92=IFCQUANTITYVOLUME('NetVolume',$,#4,20.,$);
#93=IFCRELASSOCIATESMATERIAL('a2',$,$,$,(#90),#12);`);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        expect(extractMaterialVolumes(store, alias, view).associations[0].definitionId).toBe(50);
        view.createEntity('IFCRELDEFINESBYTYPE', ['r2', null, null, null, [alias], 90]);
        expect(extractMaterialVolumes(store, alias, view)).toMatchObject({
            elementVolume: 20, associations: [{ definitionId: 12, shares: [{ materialId: 12, volume: 20 }] }],
        });
        view.deleteEntity(93);
        expect(extractMaterialVolumes(store, alias, view).associations).toEqual([]);
    });

    it.each(['missing', 'cleared'])('#13363 skips a %s NetVolume before GrossVolume', async state => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,${state === 'missing' ? '$' : '8.'},$);
#23=IFCQUANTITYVOLUME('GrossVolume',$,$,9.,$);
${quantities('#22,#23')}`);
        const view = new MutablePropertyView(null, 'm');
        if (state === 'cleared') view.setPositionalAttribute(22, 3, null);
        expect(extractMaterialVolumes(store, 10, state === 'missing' ? null : view))
            .toMatchObject({ elementVolume: 9, volumeSource: 'GrossVolume' });
    });

    // #13363 review regressions
    const occurrenceModel = model.replace('(#32)', '$') + "\n#35=IFCRELDEFINESBYPROPERTIES('q',$,$,$,(#10),#32);";

    it('#13363 reports a context-dependent project length unit used by Width', async () => {
        const store = await parse(`${occurrenceModel}
#7=IFCCONTEXTDEPENDENTUNIT(#8,.LENGTHUNIT.,'local length');
#8=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);`, '#7,#4');
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    it.each(['occurrence', 'type'])('#13363 reports a null source %s list alongside a valid set', async owner => {
        const body = owner === 'type' ? model.replace('(#32)', '(#32,#70)') : occurrenceModel;
        const store = await parse(`${body}
#70=IFCELEMENTQUANTITY('d',$,'Other',$,$,$);
${owner === 'occurrence' ? "#71=IFCRELDEFINESBYPROPERTIES('d',$,$,$,(#10),#70);" : ''}`);
        const emptyView = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(emptyView).toMatchObject({ elementVolume: owner === 'type' ? null : 8, complete: false });
        expect(extractMaterialVolumes(store, 10)).toEqual(emptyView);
    });

    it.each(['#999', '#33,#999', '#60,#999'])('#13363 refuses missing members in a discarded related set on strict volume reads (%s)', async refs => {
        const store = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(${refs}));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
        const emptyView = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(emptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(store, 10)).toEqual(emptyView);
        expect(readTypeQuantitiesForElement(store, 10)).toMatchObject({
            refused: false,
            quantities: { typeId: 31, quantities: [{ name: 'Qto_WallBaseQuantities' }] },
        });
    });

    it.each(['$', '(#33,#999)', '(#60,#999)'])('#13363 reports incomplete related sets that survive the merge (%s)', async refs => {
        const store = await parse(`${model}
#36=IFCELEMENTQUANTITY('other',$,'Other',$,$,${refs});
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
        const emptyView = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(emptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(store, 10)).toEqual(emptyView);
    });

    // #13363 review round 4 finding 5 & code review 2: any declared occurrence Width (unresolved unit, missing, or negative) keeps its refusal instead of taking type widths.
    it.each([
        ['unresolved unit', '#999', '12.'],
        ['missing value', '$', '$'],
        ['negative value', '$', '-12.'],
    ])('#13363 keeps an occurrence Width refusal (%s) instead of replacing it with type widths', async (_label, unit, value) => {
        const store = await parse(`${model}
#70=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#71),'Layer',$,$);
#71=IFCQUANTITYLENGTH('Width',$,${unit},${value},$);
${quantities('#70')}`);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    it('#13363 ignores the refused Width slot consumed by an explicit fraction', async () => {
        const store = await parse(occurrenceModel.replace('#11,$,$);', '#11,0.25,$);').replace('$,125.', '#999,125.'));
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result.associations[0].shares.map(s => s.width)).toEqual([undefined, 0.375]);
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            expect(result.complete).toBe(true);
        }
    });

    it.each(['Width', 'NetVolume'])('#13363 reports an unreadable explicit %s unit', async name => {
        const broken = name === 'Width' ? occurrenceModel.replace('#5,0.375', '#999,0.375')
            : occurrenceModel.replace('#4,8.', '#999,8.');
        const store = await parse(broken);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ complete: false, elementVolume: name === 'Width' ? 8 : null });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual(name === 'Width' ? [4, 4] : [null, null]);
        }
    });

    it('#13363 reports refused project widths on fresh and cached reads', async () => {
        const store = await parse(occurrenceModel);
        const view = new MutablePropertyView(null, 'm');
        const read = () => extractMaterialVolumes(store, 10, view);
        expect(read().associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        view.setPositionalAttribute(1, 8, null);
        for (const result of [read(), read()]) {
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
        }
    });

    it('#13363 switches an occurrence from cubic millimetres to project units', async () => {
        const store = await parse(occurrenceModel.replace('#4,8.', '#6,8000000000.'));
        const view = viewWithQuantities(store);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeCloseTo(8);
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume, null);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 9, complete: true });
    });

    it.each(['occurrence', 'type'])('#13363 removes a %s unit through a view without a mutation lookup', async owner => {
        const store = await parse((owner === 'type' ? model : occurrenceModel).replace('#4,8.', '#6,8000000000.'));
        const id = owner === 'type' ? 31 : 10;
        const view = viewWithQuantities(store, owner === 'type' ? [31] : []);
        Object.defineProperty(view, 'getQuantityMutation', { value: undefined });
        view.setQuantity(id, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume, null);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 9, complete: true });
    });

    it.each(['occurrence', 'type'])('#13363 bounds source %s complex child reads', async owner => {
        const body = owner === 'type' ? model : occurrenceModel;
        const store = await parse(body.replace('#60,#61', Array(90).fill('#60').join(','))
            .replace('(#62)', '(' + Array(90).fill('#62').join(',') + ')'));
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            const result = extractMaterialVolumes(store, 10);
            const reads = decode.mock.calls.filter(([ref]) => ref.expressId === 62).length;
            expect(reads).toBeGreaterThan(0);
            expect(reads).toBeLessThanOrEqual(4096);
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
        } finally {
            decode.mockRestore();
        }
    });

    it('#13363 preserves related type volumes without a quantity map', async () => {
        const store = await parse(occurrenceModel.replace('(#10),#32', '(#31),#32').replace('#4,8.', '#6,8000000000.'));
        const expected = extractMaterialVolumes(store, 10);
        expect(expected.elementVolume).toBeCloseTo(8);
        const byId = new Map(store.entityIndex.byId);
        const definition = byId.get(32);
        if (!definition) throw new Error('Missing type quantity set');
        byId.delete(32);
        const unmapped = { ...store, onDemandQuantityMap: undefined };
        expect(extractMaterialVolumes(unmapped, 10)).toEqual(expected);
        expect(extractMaterialVolumes({
            ...unmapped, entityIndex: { ...store.entityIndex, byId }, deferredEntityIndex: new Map([[32, definition]]),
        }, 10)).toEqual(expected);
    });

    it('#13363 distinguishes a null native Quantities list from an empty list', async () => {
        const store = await parse(occurrenceModel);
        const view = new MutablePropertyView(null, 'm');
        view.setPositionalAttribute(32, 5, null);
        expect(() => extractQuantitiesOnDemand(store, 10, view)).toThrow(OccurrenceQuantityReadError);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, complete: false });
        view.setPositionalAttribute(32, 5, []);
        expect(extractQuantitiesOnDemand(store, 10, view)).toEqual([]);
    });

    it.each(['source occurrence', 'native occurrence', 'source type'])(
        '#13363 retains GrossVolume but reports a missing top-level member on a %s', async owner => {
            const body = owner === 'source type' ? model : occurrenceModel;
            const store = await parse(body.replace('NetVolume', 'GrossVolume').replace('#33,#60', '#33,#999,#60'));
            const view = owner === 'native occurrence' ? new MutablePropertyView(null, 'm') : undefined;
            const result = extractMaterialVolumes(store, 10, view);
            if (owner === 'source type') {
                expect(result).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
                expect(result).toEqual(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm')));
                return;
            }
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'GrossVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            if (view) {
                view.deleteEntity(999);
                expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
            }
        },
    );

    // #13363 review round 4 finding 4 (4904767794): an unreadable set id in onDemandQuantityMap or a dangling DefinesByProperties could have held NetVolume.
    it('#13363 reports an unreadable occurrence quantity set id as incomplete alongside GrossVolume', async () => {
        const store = await parse(occurrenceModel.replace('NetVolume', 'GrossVolume'));
        store.onDemandQuantityMap?.set(10, [999, 32]);
        expect(extractMaterialVolumes(store, 10)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        view.deleteEntity(999);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });

        const dangling = await parse(`${occurrenceModel.replace('NetVolume', 'GrossVolume')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#999);`);
        expect(extractMaterialVolumes(dangling, 10)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        expect(extractMaterialVolumes({ ...dangling, onDemandQuantityMap: undefined }, 10)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        const danglingView = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(dangling, 10, danglingView)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        danglingView.deleteEntity(999);
        expect(extractMaterialVolumes(dangling, 10, danglingView)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });
        const detachedView = new MutablePropertyView(null, 'm');
        detachedView.deleteEntity(70);
        expect(extractMaterialVolumes(dangling, 10, detachedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });

        const withPset = await parse(`${occurrenceModel.replace('NetVolume', 'GrossVolume')}
#70=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());
#71=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#70);`);
        for (const current of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(withPset, 10, current)).toMatchObject({
                elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
            });
        }

        const danglingType = await parse(`${model.replace('NetVolume', 'GrossVolume')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#999);`);
        expect(extractMaterialVolumes(danglingType, 10)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
        });
        expect(extractMaterialVolumes(danglingType, 10, new MutablePropertyView(null, 'm')).complete).toBe(false);
    });

    // #13363 code review 1: a dangling target inside a set-valued RelatingPropertyDefinition must fail completeness on view reads too.
    it('#13363 reports dangling targets inside set-valued RelatingPropertyDefinition on source and view', async () => {
        const setOnOccurrence = await parse(occurrenceModel.replace('NetVolume', 'GrossVolume').replace('(#10),#32', '(#10),(#999,#32)'), '#3,#4', 'IFC4X3');
        for (const current of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(setOnOccurrence, 10, current)).toMatchObject({
                elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
            });
        }
        const tombstonedOcc = new MutablePropertyView(null, 'm');
        tombstonedOcc.deleteEntity(999);
        expect(extractMaterialVolumes(setOnOccurrence, 10, tombstonedOcc)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });
        const droppedFromSet = new MutablePropertyView(null, 'm');
        droppedFromSet.setPositionalAttribute(35, 5, [32]);
        expect(extractMaterialVolumes(setOnOccurrence, 10, droppedFromSet)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });

        const typedSetOnOcc = await parse(`${occurrenceModel.replace('NetVolume', 'GrossVolume')}
#71=IFCELEMENTQUANTITY('qt2',$,'Qto_Extra',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,#4,11.,$);
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#999,#71)));`);
        for (const current of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(typedSetOnOcc, 10, current)).toMatchObject({
                elementVolume: 11, volumeSource: 'NetVolume', complete: false,
            });
        }
        const cleanedTypedTarget = new MutablePropertyView(null, 'm');
        cleanedTypedTarget.setPositionalAttribute(70, 5, [71]);
        expect(extractMaterialVolumes(typedSetOnOcc, 10, cleanedTypedTarget)).toMatchObject({
            elementVolume: 11, volumeSource: 'NetVolume', complete: true,
        });
        const detachedRelOnly = new MutablePropertyView(null, 'm');
        detachedRelOnly.deleteEntity(70);
        expect(hasDanglingDefinedTarget(typedSetOnOcc, 10, detachedRelOnly)).toBe(false);
        expect(extractMaterialVolumes(typedSetOnOcc, 10, detachedRelOnly).complete).toBe(false);
        const detachedTypedSet = new MutablePropertyView(null, 'm');
        detachedTypedSet.deleteEntity(70);
        detachedTypedSet.deleteEntity(71);
        expect(extractMaterialVolumes(typedSetOnOcc, 10, detachedTypedSet)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });

        const setOnType = await parse(`${model.replace('NetVolume', 'GrossVolume').replace('(#32)', '$')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),(#999,#32));`, '#3,#4', 'IFC4X3');
        for (const current of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(setOnType, 10, current)).toMatchObject({
                elementVolume: 8, volumeSource: 'GrossVolume', complete: false,
            });
        }
        expect(readCurrentTypeQuantities(setOnType, 10, new MutablePropertyView(null, 'm')).status).toBe('unavailable');
        const tombstonedType = new MutablePropertyView(null, 'm');
        tombstonedType.deleteEntity(999);
        expect(extractMaterialVolumes(setOnType, 10, tombstonedType)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });
        const detachedTypeRel = new MutablePropertyView(null, 'm');
        detachedTypeRel.deleteEntity(70);
        expect(extractMaterialVolumes(setOnType, 10, detachedTypeRel)).toMatchObject({
            elementVolume: null, volumeSource: null, complete: true,
        });
        const droppedTypeTarget = new MutablePropertyView(null, 'm');
        droppedTypeTarget.setPositionalAttribute(70, 5, [32]);
        expect(extractMaterialVolumes(setOnType, 10, droppedTypeTarget)).toMatchObject({
            elementVolume: 8, volumeSource: 'GrossVolume', complete: true,
        });
    });

    // #13363 code review round 5 finding 1 (updated for Neon re-review round 5 finding 1):
    // flat readCurrentTypeQuantities returns value: null when unavailable (#7353),
    // while visiting reads retain readable partial sets for material volumes.
    it('#13363 returns null on flat unavailable type read while visiting keeps readable sets on dangling DefinesByProperties target', async () => {
        const store = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#33)')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),(#999,#32));`, '#3,#4', 'IFC4X3');
        const expected = {
            typeName: 'Type',
            typeId: 31,
            quantities: [{
                name: 'Qto_WallBaseQuantities',
                globalId: 'qt',
                quantities: [{
                    name: 'NetVolume',
                    type: QuantityType.Volume,
                    value: 8,
                    explicitUnit: 'm³',
                    explicitUnitSiScale: 1,
                }],
            }],
        };
        expect(extractTypeQuantitiesOnDemand(store, 10)).toEqual(expected);
        expect(readTypeQuantitiesForElement(store, 10)).toEqual({ quantities: expected, refused: true });

        const view = new MutablePropertyView(null, 'm');
        expect(readCurrentTypeQuantities(store, 10, view)).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: null,
        });
        expect(extractTypeQuantitiesOnDemand(store, 10, view)).toBeNull();
        expect(readTypeQuantitiesForElement(store, 10, view)).toEqual({ quantities: null, refused: true });
        expect(readCurrentTypeQuantitiesVisiting(store, 10, view, () => {})).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: expected,
        });
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });

        const tombstoned = new MutablePropertyView(null, 'm');
        tombstoned.deleteEntity(999);
        expect(readCurrentTypeQuantities(store, 10, tombstoned)).toEqual({
            status: 'available',
            reason: null,
            value: expected,
        });

        view.setPositionalAttribute(70, 5, [32]);
        expect(readCurrentTypeQuantities(store, 10, view)).toEqual({
            status: 'available',
            reason: null,
            value: expected,
        });
    });

    // #13363 review 4905356618: missing HasPropertySets member keeps readable sibling sets on visiting reads while flat read returns null.
    it('#13363 review 4905356618 retains readable HasPropertySets sets on visiting reads while flat read returns null', async () => {
        const store = await parse(model.replace('(#32)', '(#999,#32)'));
        const expected = {
            typeName: 'Type',
            typeId: 31,
            quantities: [{
                name: 'Qto_WallBaseQuantities',
                globalId: 'qt',
                quantities: [{
                    name: 'NetVolume',
                    type: QuantityType.Volume,
                    value: 8,
                    explicitUnit: 'm³',
                    explicitUnitSiScale: 1,
                }],
            }],
        };

        const sourceResult = extractMaterialVolumes(store, 10);
        expect(sourceResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
        expect(sourceResult.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);

        const view = new MutablePropertyView(null, 'm');
        expect(readCurrentTypeQuantities(store, 10, view)).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: null,
        });
        expect(extractTypeQuantitiesOnDemand(store, 10, view)).toBeNull();
        expect(readCurrentTypeQuantitiesVisiting(store, 10, view, () => {})).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: expected,
        });
        const viewResult = extractMaterialVolumes(store, 10, view);
        expect(viewResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
        expect(viewResult.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);

        const tombstoned = new MutablePropertyView(null, 'm');
        tombstoned.deleteEntity(999);
        expect(readCurrentTypeQuantitiesVisiting(store, 10, tombstoned, () => {})).toEqual({
            status: 'available',
            reason: null,
            value: expected,
        });
        const recovered = extractMaterialVolumes(store, 10, tombstoned);
        expect(recovered).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        expect(recovered.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);

        const flatStore = await parse(model.replace('(#32)', '(#999,#32)').replace('(#33,#60,#61)', '(#33)'));
        expect(readCurrentTypeQuantities(flatStore, 10, view)).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: null,
        });
        expect(extractTypeQuantitiesOnDemand(flatStore, 10, view)).toBeNull();
        expect(readCurrentTypeQuantitiesVisiting(flatStore, 10, view, () => {})).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: expected,
        });
        expect(readCurrentTypeQuantities(flatStore, 10, tombstoned)).toEqual({
            status: 'available',
            reason: null,
            value: expected,
        });
    });

    // #13363 code review round 6 finding 2: edited relationships of other classes are not decoded.
    it('#13363 skips edited non-property relationships before decoding them', async () => {
        const store = await parse(`${occurrenceModel}
#80=IFCRELAGGREGATES('ra',$,$,$,#10,(#13));`);
        const view = new MutablePropertyView(null, 'm');
        view.setPositionalAttribute(80, 2, 'Renamed');
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(hasDanglingDefinedTarget(store, 10, view)).toBe(false);
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 80)).toHaveLength(0);
        } finally {
            decode.mockRestore();
        }
    });

    // #13363 code review round 5 finding 2: hasDanglingDefinedTarget checks source entity refs before effectiveMetadataRecord.
    it('#13363 avoids decoding present DefinesByProperties targets on view reads', async () => {
        const store = await parse(`${occurrenceModel}
#70=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,(#72));
#72=IFCPROPERTYSINGLEVALUE('Reference',$,IFCTEXT('Wall'),$);
#71=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#10),#70);`);
        const view = new MutablePropertyView(null, 'm');
        const getEntity = vi.spyOn(store, 'getEntity');
        const readNew = vi.spyOn(view, 'readNewEntity');
        const attrMutations = vi.spyOn(view, 'getAttributeMutationsForEntity');
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(hasDanglingDefinedTarget(store, 10, view)).toBe(false);
            expect(getEntity.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(readNew.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(attrMutations.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 70 || ref.expressId === 32)).toHaveLength(0);

            view.deleteEntity(70);
            expect(hasDanglingDefinedTarget(store, 10, view)).toBe(false);
            expect(getEntity.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(readNew.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(attrMutations.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
        } finally {
            getEntity.mockRestore();
            readNew.mockRestore();
            attrMutations.mockRestore();
            decode.mockRestore();
        }

        const psetRef = store.entityIndex.byId.get(70);
        if (!psetRef) throw new Error('Missing property set ref');
        const byId = new Map(store.entityIndex.byId);
        byId.delete(70);
        const deferredStore: IfcDataStore = {
            ...store,
            entityIndex: { ...store.entityIndex, byId },
            deferredEntityIndex: new Map([[70, psetRef]]),
        };
        const deferredView = new MutablePropertyView(null, 'm');
        const deferredGet = vi.spyOn(deferredStore, 'getEntity');
        const deferredReadNew = vi.spyOn(deferredView, 'readNewEntity');
        const deferredAttrMutations = vi.spyOn(deferredView, 'getAttributeMutationsForEntity');
        try {
            expect(hasDanglingDefinedTarget(deferredStore, 10, deferredView)).toBe(false);
            expect(deferredGet.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(deferredReadNew.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
            expect(deferredAttrMutations.mock.calls.filter(([id]) => id === 70 || id === 32)).toHaveLength(0);
        } finally {
            deferredGet.mockRestore();
            deferredReadNew.mockRestore();
            deferredAttrMutations.mockRestore();
        }

        const missingStore = await parse(`${occurrenceModel}
#71=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#10),(#999,#32));`, '#3,#4', 'IFC4X3');
        const missingView = new MutablePropertyView(null, 'm');
        const missingGet = vi.spyOn(missingStore, 'getEntity');
        const missingReadNew = vi.spyOn(missingView, 'readNewEntity');
        try {
            expect(hasDanglingDefinedTarget(missingStore, 10, missingView)).toBe(true);
            expect(missingGet.mock.calls.filter(([id]) => id === 999)).toHaveLength(1);
            expect(missingGet.mock.calls.filter(([id]) => id === 32)).toHaveLength(0);
            expect(missingReadNew.mock.calls.filter(([id]) => id === 999)).toHaveLength(1);

            missingView.setExpressIdWatermark(998);
            missingView.createEntity('IFCPROPERTYSET', ['ps', null, 'Created', null, []]);
            expect(hasDanglingDefinedTarget(missingStore, 10, missingView)).toBe(false);
            expect(missingGet.mock.calls.filter(([id]) => id === 32)).toHaveLength(0);
        } finally {
            missingGet.mockRestore();
            missingReadNew.mockRestore();
        }
    });

    // #13363 code review round 5 finding 3: edited or view-created DefinesByProperties relationships report dangling targets.
    it('#13363 reports dangling targets added by edited or view-created DefinesByProperties relationships', async () => {
        const store = await parse(occurrenceModel, '#3,#4', 'IFC4X3');
        const editedView = new MutablePropertyView(null, 'm');
        editedView.setPositionalAttribute(35, 5, [999, 32]);
        expect(extractMaterialVolumes(store, 10, editedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        editedView.setPositionalAttribute(35, 5, ['#999', '#32']);
        expect(extractMaterialVolumes(store, 10, editedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        editedView.setPositionalAttribute(35, 5, { typed: { type: 'IfcPropertySetDefinitionSet', value: [999, 32] } });
        expect(extractMaterialVolumes(store, 10, editedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        editedView.setPositionalAttribute(35, 5, [32]);
        expect(extractMaterialVolumes(store, 10, editedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });
        editedView.setPositionalAttribute(35, 5, [999, 32]);
        editedView.deleteEntity(999);
        expect(extractMaterialVolumes(store, 10, editedView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });

        const createdView = new MutablePropertyView(null, 'm');
        createdView.setExpressIdWatermark(1000);
        const rel = createdView.createEntity('IFCRELDEFINESBYPROPERTIES', ['r2', null, null, null, [10], [999, 32]]).expressId;
        expect(extractMaterialVolumes(store, 10, createdView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        const pset = createdView.createEntity('IFCPROPERTYSET', ['ps', null, 'Created', null, []]).expressId;
        createdView.setPositionalAttribute(rel, 5, [pset, 32]);
        expect(extractMaterialVolumes(store, 10, createdView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });
        createdView.setPositionalAttribute(rel, 5, [999, 32]);
        createdView.deleteEntity(rel);
        expect(extractMaterialVolumes(store, 10, createdView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });

        const movedStore = await parse(`${occurrenceModel}
#72=IFCPROPERTYSET('ps',$,'Pset',$,());
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#13),(#999,#72));`, '#3,#4', 'IFC4X3');
        const movedView = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(movedStore, 13, movedView).complete).toBe(false);
        expect(extractMaterialVolumes(movedStore, 10, movedView).complete).toBe(true);
        movedView.setPositionalAttribute(70, 4, [10]);
        expect(extractMaterialVolumes(movedStore, 10, movedView).complete).toBe(false);
        expect(extractMaterialVolumes(movedStore, 13, movedView).complete).toBe(true);

        const typeStore = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#33)')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#32);`, '#3,#4', 'IFC4X3');
        const editedTypeView = new MutablePropertyView(null, 'm');
        editedTypeView.setPositionalAttribute(70, 5, [999, 32]);
        expect(extractMaterialVolumes(typeStore, 10, editedTypeView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        expect(readCurrentTypeQuantities(typeStore, 10, editedTypeView)).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: null,
        });
        const createdTypeView = new MutablePropertyView(null, 'm');
        createdTypeView.createEntity('IFCRELDEFINESBYPROPERTIES', ['r3', null, null, null, [31], [999, 32]]);
        expect(extractMaterialVolumes(typeStore, 10, createdTypeView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        expect(readCurrentTypeQuantities(typeStore, 10, createdTypeView)).toEqual({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: null,
        });

        const partialView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: id => id === 35 ? new Map([[5, [999, 32]]]) : null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 1,
        };
        expect(hasDanglingDefinedTarget(store, 10, partialView)).toBe(true);

        const aliasView = new MutablePropertyView(null, 'm');
        aliasView.setExpressIdWatermark(1000);
        const alias = aliasView.createEntity('IFCWALL', ['wa', null, 'WallAlias', null, null, null, null, null, null]).expressId;
        aliasView.setEntityAlias(alias, 10);
        const aliasPset = aliasView.createEntity('IFCPROPERTYSET', ['pa', null, 'AliasPset', null, []]).expressId;
        aliasView.createEntity('IFCRELDEFINESBYPROPERTIES', ['ra', null, null, null, [alias], [999, aliasPset]]);
        expect(extractMaterialVolumes(store, alias, aliasView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
        aliasView.deleteEntity(999);
        expect(extractMaterialVolumes(store, alias, aliasView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });
    });

    // #13363 code review round 5 finding 4: missing getEdges on view reads does not ignore deleted or edited relationships.
    it('#13363 keeps source dangling targets incomplete when inverse getEdges is absent', async () => {
        const store = await parse(`${occurrenceModel}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),(#999,#32));`, '#3,#4', 'IFC4X3');
        const baseInverse = store.relationships.inverse;
        const legacyInverse: typeof baseInverse = {
            ...baseInverse,
            getTargets: baseInverse.getTargets.bind(baseInverse),
            getEdges: baseInverse.getEdges.bind(baseInverse),
            hasAnyEdges: baseInverse.hasAnyEdges.bind(baseInverse),
        };
        Object.defineProperty(legacyInverse, 'getEdges', { value: undefined });
        const legacyStore: IfcDataStore = {
            ...store,
            relationships: {
                ...store.relationships,
                inverse: legacyInverse,
            },
        };

        expect(hasDanglingDefinedTarget(legacyStore, 10)).toBe(true);
        // An unedited view must agree with the source read.
        expect(hasDanglingDefinedTarget(legacyStore, 10, new MutablePropertyView(null, 'm'))).toBe(true);

        // Without edges the owning relationship is unknown, so deleting or
        // cleaning it stays conservatively incomplete.
        const deletedView = new MutablePropertyView(null, 'm');
        deletedView.deleteEntity(70);
        expect(hasDanglingDefinedTarget(legacyStore, 10, deletedView)).toBe(true);

        const cleanedView = new MutablePropertyView(null, 'm');
        cleanedView.setPositionalAttribute(70, 5, [32]);
        expect(hasDanglingDefinedTarget(legacyStore, 10, cleanedView)).toBe(true);

        const addedView = new MutablePropertyView(null, 'm');
        addedView.setPositionalAttribute(70, 5, [888, 32]);
        expect(hasDanglingDefinedTarget(legacyStore, 10, addedView)).toBe(true);
    });

    // #13363 review round 5 finding 2: unindexed non-plain source DefinesByProperties rows report dangling targets.
    it('#13363 review round 5 finding 2 detects dangling targets in unindexed non-plain DefinesByProperties rows', async () => {
        for (const attr5 of [
            "(#999,#32,'bad')",
            '(#999,#32,#0)',
            '(#999,#32,0)',
            "IFCPROPERTYSETDEFINITIONSET((#999,#32,'bad'))",
        ]) {
            const typeStore = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#33)')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),${attr5});`, '#3,#4', 'IFC4X3');
            expect(hasDanglingDefinedTarget(typeStore, 31)).toBe(true);
            expect(extractMaterialVolumes(typeStore, 10)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
            const view = new MutablePropertyView(null, 'm');
            expect(hasDanglingDefinedTarget(typeStore, 31, view)).toBe(true);
            expect(extractMaterialVolumes(typeStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
            expect(readCurrentTypeQuantities(typeStore, 10, view)).toEqual({
                status: 'unavailable',
                reason: 'Native type quantity definition is unreadable',
                value: null,
            });

            const cleaned = new MutablePropertyView(null, 'm');
            cleaned.setPositionalAttribute(70, 5, [32]);
            expect(hasDanglingDefinedTarget(typeStore, 31, cleaned)).toBe(false);
            expect(extractMaterialVolumes(typeStore, 10, cleaned)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });

            const deleted = new MutablePropertyView(null, 'm');
            deleted.deleteEntity(70);
            expect(hasDanglingDefinedTarget(typeStore, 31, deleted)).toBe(false);
            expect(extractMaterialVolumes(typeStore, 10, deleted)).toMatchObject({
                elementVolume: null,
                volumeSource: null,
                complete: true,
            });
        }

        for (const attr5 of [
            "(#999,'bad')",
            '(#999,#0)',
            '(#999,0)',
            '(#32,#0)',
        ]) {
            const occStore = await parse(`${occurrenceModel}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),${attr5});`, '#3,#4', 'IFC4X3');
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(hasDanglingDefinedTarget(occStore, 10, view)).toBe(true);
                expect(extractMaterialVolumes(occStore, 10, view)).toMatchObject({
                    elementVolume: 8,
                    volumeSource: 'NetVolume',
                    complete: false,
                });
            }

            const cleaned = new MutablePropertyView(null, 'm');
            cleaned.setPositionalAttribute(70, 5, [32]);
            expect(hasDanglingDefinedTarget(occStore, 10, cleaned)).toBe(false);
            expect(extractMaterialVolumes(occStore, 10, cleaned)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });

            const deleted = new MutablePropertyView(null, 'm');
            deleted.deleteEntity(70);
            expect(hasDanglingDefinedTarget(occStore, 10, deleted)).toBe(false);
            expect(extractMaterialVolumes(occStore, 10, deleted)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }

        const retrySource = await parse(`${occurrenceModel}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),(#999,'bad'));`, '#3,#4', 'IFC4X3');
        const retryStore: IfcDataStore = {
            ...retrySource,
            selectionRelationshipIndex: {
                ...retrySource.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [70],
            },
        };
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(retryStore, 10, view)).toBe(true);
        }

        const noIndexStore: IfcDataStore = { ...retrySource, selectionRelationshipIndex: undefined };
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(noIndexStore, 10, view)).toBe(true);
        }

        const baseInverse = retrySource.relationships.inverse;
        const noEdgesInverse: typeof baseInverse = {
            ...baseInverse,
            getTargets: baseInverse.getTargets.bind(baseInverse),
            getEdges: baseInverse.getEdges.bind(baseInverse),
            hasAnyEdges: baseInverse.hasAnyEdges.bind(baseInverse),
        };
        Object.defineProperty(noEdgesInverse, 'getEdges', { value: undefined });
        const noEdgesStore: IfcDataStore = {
            ...retrySource,
            relationships: { ...retrySource.relationships, inverse: noEdgesInverse },
        };
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(noEdgesStore, 10, view)).toBe(true);
        }
    });

    // #13363 review round 5 finding 3: duplicate type quantity names match by identity/order in journal projection.
    it('#13363 review round 5 finding 3 matches duplicate type quantity names by identity and order during journal projection', async () => {
        for (const [firstValue, expectedVolume] of [
            ['8000000000.', 8],
            ['9000000000.', 9],
        ] as const) {
            const store = await parse(`${model.replace('(#33,#60,#61)', '(#64,#65,#33)')}
#64=IFCQUANTITYLENGTH('Width',$,$,10.,$);
#65=IFCQUANTITYVOLUME('NetVolume',$,#6,${firstValue},$);`);
            expect(extractMaterialVolumes(store, 10)).toMatchObject({
                elementVolume: expectedVolume,
                volumeSource: 'NetVolume',
                complete: true,
            });

            const view = viewWithQuantities(store, [31]);
            view.deleteQuantity(31, 'Qto_WallBaseQuantities', 'Width');
            const current = readCurrentTypeQuantities(store, 10, view);
            expect(current.reason).toBeNull();
            expect(current.status).toBe('available');
            expect(current.value?.quantities[0].quantities).toEqual([
                { name: 'NetVolume', type: QuantityType.Volume, value: Number(firstValue), explicitUnit: 'mm³', explicitUnitSiScale: 1e-9 },
                { name: 'NetVolume', type: QuantityType.Volume, value: 8, explicitUnit: 'm³', explicitUnitSiScale: 1 },
            ]);
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
                elementVolume: expectedVolume,
                volumeSource: 'NetVolume',
                complete: true,
            });

            const clonedView = viewWithQuantities(store, [31]);
            clonedView.deleteQuantity(31, 'Qto_WallBaseQuantities', 'Width');
            const readQuantities = clonedView.getQuantitiesForEntity.bind(clonedView);
            Object.defineProperty(clonedView, 'getQuantitiesForEntity', {
                value: (id: number, baseProvider?: Parameters<typeof readQuantities>[1], includeEmpty?: boolean) =>
                    readQuantities(id, baseProvider, includeEmpty).map(set => ({
                        ...set,
                        quantities: set.quantities.map(q => ({ ...q })),
                    })),
            });
            expect(readCurrentTypeQuantities(store, 10, clonedView).status).toBe('available');
            expect(extractMaterialVolumes(store, 10, clonedView)).toMatchObject({
                elementVolume: expectedVolume,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }
    });

    // #13363 review round 5 finding 4: malformed non-reference tokens in edited/created RelatingPropertyDefinition are flagged.
    it('#13363 review round 5 finding 4 flags malformed non-reference tokens in edited or created RelatingPropertyDefinition', async () => {
        const occStore = await parse(occurrenceModel, '#3,#4', 'IFC4X3');
        const typeStore = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#33)')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#32);`, '#3,#4', 'IFC4X3');
        const malformedWithTarget: unknown[] = [
            ['#32x', 32],
            ['$', 32],
            [null, 32],
            [0, 32],
            ['#0', 32],
            ['IFCPROPERTYSETDEFINITIONSET', ['#32x', 32]],
        ];
        const malformedWithoutTarget: unknown[] = [
            '$',
            null,
            0,
            '#0',
            [],
            ['IFCPROPERTYSETDEFINITIONSET', []],
            ['IFCLABEL', [32]],
        ];

        for (const bad of [...malformedWithTarget, ...malformedWithoutTarget]) {
            const occView = new MutablePropertyView(null, 'm');
            occView.setPositionalAttribute(35, 5, bad as never);
            expect(hasDanglingDefinedTarget(occStore, 10, occView)).toBe(true);
            expect(extractMaterialVolumes(occStore, 10, occView)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }

        for (const bad of malformedWithTarget) {
            const typeView = new MutablePropertyView(null, 'm');
            typeView.setPositionalAttribute(70, 5, bad as never);
            expect(hasDanglingDefinedTarget(typeStore, 31, typeView)).toBe(true);
            expect(readCurrentTypeQuantities(typeStore, 10, typeView)).toEqual({
                status: 'unavailable',
                reason: 'Native type quantity definition is unreadable',
                value: null,
            });
            expect(extractMaterialVolumes(typeStore, 10, typeView)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }

        for (const bad of malformedWithoutTarget) {
            const typeView = new MutablePropertyView(null, 'm');
            typeView.setPositionalAttribute(70, 5, bad as never);
            expect(hasDanglingDefinedTarget(typeStore, 31, typeView)).toBe(true);
            const current = readCurrentTypeQuantities(typeStore, 10, typeView);
            expect(current.status).toBe('unavailable');
            expect(current.value).toBeNull();
            expect(typeof current.reason).toBe('string');
            expect(extractMaterialVolumes(typeStore, 10, typeView)).toMatchObject({
                elementVolume: null,
                volumeSource: null,
                complete: false,
            });
        }

        const recovered = new MutablePropertyView(null, 'm');
        for (const valid of [[32], '#32', { typed: { type: 'IfcPropertySetDefinitionSet', value: [32] } }] as const) {
            recovered.setPositionalAttribute(35, 5, valid as never);
            expect(hasDanglingDefinedTarget(occStore, 10, recovered)).toBe(false);
            expect(extractMaterialVolumes(occStore, 10, recovered)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }

        const createdView = new MutablePropertyView(null, 'm');
        createdView.setExpressIdWatermark(1000);
        const rel = createdView.createEntity('IFCRELDEFINESBYPROPERTIES', ['r3', null, null, null, [10], ['#32x', 32]]).expressId;
        expect(hasDanglingDefinedTarget(occStore, 10, createdView)).toBe(true);
        expect(extractMaterialVolumes(occStore, 10, createdView).complete).toBe(false);
        for (const bad of [null, 0, []] as const) {
            createdView.setPositionalAttribute(rel, 5, bad as never);
            expect(hasDanglingDefinedTarget(occStore, 10, createdView)).toBe(true);
        }
        createdView.setPositionalAttribute(rel, 5, [32]);
        expect(hasDanglingDefinedTarget(occStore, 10, createdView)).toBe(false);
        expect(extractMaterialVolumes(occStore, 10, createdView).complete).toBe(true);

        const partialView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: id => id === 35 ? new Map([[5, ['#32x', 32]]]) : null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 1,
        };
        expect(hasDanglingDefinedTarget(occStore, 10, partialView)).toBe(true);

        const strayNumberStore = await parse(`${occurrenceModel}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        const nameEditView = new MutablePropertyView(null, 'm');
        nameEditView.setPositionalAttribute(70, 2, 'Renamed');
        expect(hasDanglingDefinedTarget(strayNumberStore, 10, nameEditView)).toBe(false);
        expect(extractMaterialVolumes(strayNumberStore, 10, nameEditView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
    });

    // #13363 code review round 5 finding 5: visiting type reads distinguish definition-level problems from missing complex children.
    it('#13363 uses definition-level refusal reasons instead of complex-child reasons on visiting type reads', async () => {
        const badHasPropertySets = await parse(model.replace('(#32)', '(#32,$)'));
        const badHasResult = readCurrentTypeQuantitiesVisiting(badHasPropertySets, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(badHasResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native type quantity definition references are unreadable',
            value: { typeId: 31 },
        });
        expect(badHasResult.value?.quantities.map(q => q.name)).toEqual(['Qto_WallBaseQuantities']);

        const danglingTarget = await parse(`${model.replace('(#32)', '$')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),(#999,#32));`, '#3,#4', 'IFC4X3');
        const danglingResult = readCurrentTypeQuantitiesVisiting(danglingTarget, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(danglingResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native type quantity definition is unreadable',
            value: { typeId: 31 },
        });
        expect(danglingResult.value?.quantities.map(q => q.name)).toEqual(['Qto_WallBaseQuantities']);

        const nullComplex = await parse(model.replace('(#62)', '$'));
        const complexResult = readCurrentTypeQuantitiesVisiting(nullComplex, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(complexResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native complex quantity children are unreadable',
            value: { typeId: 31 },
        });
        expect(complexResult.value?.quantities.map(q => q.name)).toEqual(['Qto_WallBaseQuantities']);
    });

    // #13363 review round 5 finding 5: top-level null members in IfcElementQuantity.Quantities keep a top-level reason.
    it('#13363 review round 5 finding 5 reports a top-level reason for null members in visiting type reads', async () => {
        const ownedTopNull = await parse(model.replace('(#33,#60,#61)', '(#33,$)'));
        const ownedResult = readCurrentTypeQuantitiesVisiting(ownedTopNull, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(ownedResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native type quantity references are unreadable',
            value: {
                typeId: 31,
                quantities: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetVolume', value: 8 }] }],
            },
        });

        const relatedTopNull = await parse(`${model.replace('(#32)', '$')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#32);`.replace('(#33,#60,#61)', '(#33,$)'));
        const relatedResult = readCurrentTypeQuantitiesVisiting(relatedTopNull, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(relatedResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native type quantity references are unreadable',
            value: {
                typeId: 31,
                quantities: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetVolume', value: 8 }] }],
            },
        });

        const relatedEmptyNull = await parse(`${model.replace('(#33,#60,#61)', '(#33)')}
#70=IFCELEMENTQUANTITY('other',$,'Other',$,$,($));
#71=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#70);`);
        const emptyResult = readCurrentTypeQuantitiesVisiting(relatedEmptyNull, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(emptyResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native type quantity references are unreadable',
            value: { typeId: 31 },
        });
        expect(emptyResult.value?.quantities.map(q => q.name)).toEqual(['Qto_WallBaseQuantities']);

        const relatedComplexNull = await parse(`${model.replace('(#32)', '$')}
#70=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#31),#32);`.replace('(#62)', '$'));
        const complexResult = readCurrentTypeQuantitiesVisiting(relatedComplexNull, 10, new MutablePropertyView(null, 'm'), () => {});
        expect(complexResult).toMatchObject({
            status: 'unavailable',
            reason: 'Native complex quantity children are unreadable',
            value: { typeId: 31 },
        });
    });

    // #13363 review round 5 finding 6a: view-created non-DefinesByProperties relationships are pre-filtered before decoding.
    it('#13363 review round 5 finding 6a skips decoding view-created non-DefinesByProperties relationships with positional edits', async () => {
        const store = await parse(occurrenceModel);
        for (const useReadNewEntity of [true, false]) {
            const view = new MutablePropertyView(null, 'm');
            view.setExpressIdWatermark(1000);
            const rel = view.createEntity('IFCRELAGGREGATES', ['agg-new', null, 'Agg', null, 1, [10]]);
            view.setPositionalAttribute(rel.expressId, 2, 'Renamed');
            if (!useReadNewEntity) Object.defineProperty(view, 'readNewEntity', { value: undefined });

            const posSpy = vi.spyOn(view, 'getPositionalMutationsForEntity');
            const attrSpy = vi.spyOn(view, 'getAttributeMutationsForEntity');
            try {
                expect(hasDanglingDefinedTarget(store, 10, view)).toBe(false);
                expect(posSpy.mock.calls.filter(([id]) => id === rel.expressId)).toHaveLength(0);
                expect(attrSpy.mock.calls.filter(([id]) => id === rel.expressId)).toHaveLength(0);
                expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
                    elementVolume: 8,
                    volumeSource: 'NetVolume',
                    complete: true,
                });
            } finally {
                posSpy.mockRestore();
                attrSpy.mockRestore();
            }
        }
    });

    // #13363 review round 5 finding 6b: empty IfcPhysicalComplexQuantity.HasQuantities = () reports incomplete.
    it('#13363 review round 5 finding 6b reports empty IfcPhysicalComplexQuantity.HasQuantities as incomplete', async () => {
        for (const owner of ['occurrence', 'type'] as const) {
            const body = owner === 'type' ? model : occurrenceModel;
            const emptyStore = await parse(body.replace('(#62)', '()'));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(emptyStore, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            }

            const liveStore = await parse(body);
            const liveView = new MutablePropertyView(null, 'm');
            liveView.setPositionalAttribute(60, 2, []);
            const liveResult = extractMaterialVolumes(liveStore, 10, liveView);
            expect(liveResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(liveResult.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }

        const rejectedDuplicate = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#38));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);
#38=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(),'Part',$,$);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(rejectedDuplicate, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, complete: true });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    // #13363 review 4905356634: complex group with missing Name ($/null) reports incomplete without consuming a width slot.
    it('#13363 review 4905356634 reports complex quantities with missing Name without consuming a width slot', async () => {
        for (const owner of ['occurrence', 'type'] as const) {
            const body = owner === 'type' ? model : occurrenceModel;
            const unnamedStore = await parse(body.replace("'Skin',$,(#62)", '$,$,(#62)'));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(unnamedStore, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            }

            const liveStore = await parse(body);
            const liveView = new MutablePropertyView(null, 'm');
            liveView.setPositionalAttribute(60, 0, null);
            const liveResult = extractMaterialVolumes(liveStore, 10, liveView);
            expect(liveResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(liveResult.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }

        const prefixedStore = await parse(`${occurrenceModel.replace('(#33,#60,#61)', '(#33,#59,#60,#61)')}
#59=IFCPHYSICALCOMPLEXQUANTITY($,$,(#64),'Part',$,$);
#64=IFCQUANTITYLENGTH('Width',$,$,0.9,$);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(prefixedStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const rejectedDuplicate = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#38));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);
#38=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'Part',$,$);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(rejectedDuplicate, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, complete: true });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    // #13363 review 6321237019: an unrepresentable complex Width blocks type fallback while non-Width children still allow fallback and the flat API drops it.
    it('#13363 review 6321237019 refuses an unrepresentable complex Width instead of falling back to type widths', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const unrepresentableWidth = await parse(`${model}
#70=IFCELEMENTQUANTITY('occ',$,'OccWidths',$,$,(#71));
#71=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72),'Layer',$,$);
#72=IFCQUANTITYLENGTH('Width',$,$,1.E500,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#70);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(unrepresentableWidth, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            }

            const widthPair = await parse(`${model}
#70=IFCELEMENTQUANTITY('occ',$,'OccWidths',$,$,(#71));
#71=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72,#73),'Layer',$,$);
#72=IFCQUANTITYLENGTH('Width',$,$,1.E500,$);
#73=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#70);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(widthPair, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            }

            const flatStore = await parse(`${layers}
#22=IFCQUANTITYLENGTH('Width',$,$,1.E500,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
${quantities('#22,#23')}`);
            expect(extractQuantitiesOnDemand(flatStore, 10)).toEqual([{
                name: 'Qto_WallBaseQuantities',
                globalId: 'q',
                quantities: [{
                    name: 'NetVolume',
                    type: QuantityType.Volume,
                    value: 8,
                    explicitUnit: 'm³',
                    explicitUnitSiScale: 1,
                }],
            }]);

            const nonWidthGroup = await parse(`${model}
#70=IFCELEMENTQUANTITY('occ',$,'OccWidths',$,$,(#71));
#71=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#72),'Layer',$,$);
#72=IFCQUANTITYCOUNT('Count',$,$,1.E500,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#70);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(nonWidthGroup, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            }
        } finally {
            warn.mockRestore();
        }
    });

    // #13363 review 6321237019: an indexed IfcElementQuantity that fails to decode notifies the read context and keeps readable siblings.
    it('#13363 review 6321237019 reports indexed quantity sets that fail to decode while keeping readable siblings', async () => {
        const corruptSet = (store: IfcDataStore, setId: number): IfcDataStore => {
            const ref = store.entityIndex.byId.get(setId);
            if (!ref) throw new Error(`Missing EntityRef for #${setId}`);
            const byId = new Map(store.entityIndex.byId);
            byId.set(setId, { ...ref, byteOffset: store.source.length + 10, byteLength: 5 });
            return {
                ...store,
                getEntity: id => id === setId ? null : store.getEntity(id),
                entityIndex: { ...store.entityIndex, byId },
            };
        };

        const ownedStore = corruptSet(await parse(`${model.replace('NetVolume', 'GrossVolume').replace('(#32)', '(#70,#32)')}
#70=IFCELEMENTQUANTITY('bad',$,'Broken',$,$,(#33));`), 70);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(ownedStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'GrossVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const relatedStore = corruptSet(await parse(`${model.replace('NetVolume', 'GrossVolume').replace('(#32)', '$')}
#70=IFCELEMENTQUANTITY('bad',$,'Broken',$,$,(#33));
#75=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),(#70,#32));`), 70);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(relatedStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'GrossVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const complexSiblingStore = corruptSet(await parse(`${model.replace('(#33,#60,#61)', '(#60,#61)').replace('(#32)', '(#70,#32)')}
#70=IFCELEMENTQUANTITY('bad',$,'Broken',$,$,(#33));
#76=IFCELEMENTQUANTITY('qo',$,'Qto_Occ',$,$,(#77));
#77=IFCQUANTITYVOLUME('GrossVolume',$,#4,8.,$);
#78=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#76);`), 70);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(complexSiblingStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'GrossVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const separateRelatedStore = corruptSet(await parse(`${model.replace('NetVolume', 'GrossVolume').replace('(#32)', '$')}
#70=IFCELEMENTQUANTITY('bad',$,'Broken',$,$,(#33));
#75=IFCRELDEFINESBYPROPERTIES('rt1',$,$,$,(#31),#70);
#76=IFCRELDEFINESBYPROPERTIES('rt2',$,$,$,(#31),#32);`), 70);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(separateRelatedStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'GrossVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    // #13363 code review round 8 finding 1: skip STEP whitespace and comments before '(' in sourcePropertyDefinitionValue.
    it('#13363 code review round 8 finding 1 skips STEP comments before the attribute list in sourcePropertyDefinitionValue', async () => {
        const typeBaseBody = `#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);`;

        const unclosedParenInComment = await parse(`${typeBaseBody}
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#30),#32);`);
        expect(hasDanglingDefinedTarget(unclosedParenInComment, 30)).toBe(false);
        expect(extractMaterialVolumes(unclosedParenInComment, 10)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
        const unclosedView = new MutablePropertyView(null, 'm');
        expect(hasDanglingDefinedTarget(unclosedParenInComment, 30, unclosedView)).toBe(false);
        expect(readCurrentTypeQuantities(unclosedParenInComment, 10, unclosedView)).toMatchObject({
            status: 'available',
            reason: null,
        });
        expect(extractMaterialVolumes(unclosedParenInComment, 10, unclosedView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });

        const commaInCommentWithDangling = await parse(`${typeBaseBody}
#75=IFCRELDEFINESBYPROPERTIES /* see (A,B,C) */ ('g',$,$,$,(#30),#999);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(commaInCommentWithDangling, 30, view)).toBe(true);
            expect(extractMaterialVolumes(commaInCommentWithDangling, 10, view)).toMatchObject({
                complete: false,
            });
        }

        const balancedComment = await parse(`${typeBaseBody}
#75=IFCRELDEFINESBYPROPERTIES /* see (A) */ ('g',$,$,$,(#30),(#32,1500));`);
        expect(hasDanglingDefinedTarget(balancedComment, 30)).toBe(false);
        expect(extractMaterialVolumes(balancedComment, 10)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
        const balancedView = new MutablePropertyView(null, 'm');
        expect(hasDanglingDefinedTarget(balancedComment, 30, balancedView)).toBe(false);
        expect(extractMaterialVolumes(balancedComment, 10, balancedView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });

        const occurrenceComment = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#10),#32);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(occurrenceComment, 10, view)).toBe(false);
        }
    });

    it('matches empty-view material volume extraction on unindexed IfcRelDefinesByProperties rows and typeRefusals (#13363)', async () => {
        const occBase = `#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);`;
        const occWithTypeFallbackBase = `${occBase}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#40),$,$,$,.STANDARD.);
#40=IFCELEMENTQUANTITY('qt2',$,'Qto_Type',$,$,(#41));
#41=IFCQUANTITYVOLUME('NetVolume',$,#4,20.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);`;
        const occWithIndexedQsetBase = `${occBase}
#20=IFCELEMENTQUANTITY('qi',$,'Qto_Indexed',$,$,(#21));
#21=IFCQUANTITYVOLUME('NetVolume',$,#4,5.,$);
#22=IFCRELDEFINESBYPROPERTIES('ri',$,$,$,(#10),#20);`;
        const typeBase = `#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);`;

        const assertSourceMatchesEmptyView = (store: IfcDataStore, expected: { elementVolume: number | null; complete: boolean }) => {
            const sourceResult = extractMaterialVolumes(store, 10);
            const viewResult = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
            expect(sourceResult).toEqual(viewResult);
            expect(sourceResult).toMatchObject(expected);
        };

        // 1. A comment holding `(` before the attribute list (`/* see (A */`) is
        // trivia: the byte reader indexes the row like the same row without the
        // comment (#13685), so it is not an unindexed row. Cases 2-4 are.
        const commentType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#30),#32);`);
        expect(commentType.onDemandQuantityMap?.get(30)).toEqual([32]);
        expect(commentType.selectionRelationshipIndex?.exceptionalSubjects.get(30)).toBeUndefined();
        expect(hasDanglingDefinedTarget(commentType, 30)).toBe(false);
        expect(readCurrentTypeQuantities(commentType, 10, new MutablePropertyView(null, 'm')).status).toBe('available');
        assertSourceMatchesEmptyView(commentType, { elementVolume: 8, complete: true });

        const commentOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#10),#32);`);
        expect(commentOcc.onDemandQuantityMap?.get(10)).toEqual([32]);
        expect(commentOcc.selectionRelationshipIndex?.exceptionalSubjects.get(10)).toBeUndefined();
        expect(hasDanglingDefinedTarget(commentOcc, 10)).toBe(false);
        assertSourceMatchesEmptyView(commentOcc, { elementVolume: 8, complete: true });

        const commentOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#10),#32);`);
        assertSourceMatchesEmptyView(commentOccWithType, { elementVolume: 8, complete: true });

        // 2. Non-plain set `(#32,'bad')`.
        const badSetType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),(#32,'bad'));`, '#3,#4', 'IFC4X3');
        expect(badSetType.onDemandQuantityMap?.get(30)).toBeUndefined();
        expect(badSetType.selectionRelationshipIndex?.exceptionalSubjects.get(30)).toEqual([75]);
        assertSourceMatchesEmptyView(badSetType, { elementVolume: 8, complete: true });

        const badSetOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),(#32,'bad'));`, '#3,#4', 'IFC4X3');
        expect(badSetOcc.selectionRelationshipIndex?.exceptionalSubjects.get(10)).toEqual([75]);
        assertSourceMatchesEmptyView(badSetOcc, { elementVolume: null, complete: false });

        const badSetOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),(#32,'bad'));`, '#3,#4', 'IFC4X3');
        assertSourceMatchesEmptyView(badSetOccWithType, { elementVolume: 20, complete: false });

        // 2b. The same set with its members swapped, `('bad',#32)`: decoded as
        // `['bad', 32]`, it is still a set and not a typed value `BAD(#32)` (#14169).
        const swappedSetType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),('bad',#32));`, '#3,#4', 'IFC4X3');
        expect(swappedSetType.onDemandQuantityMap?.get(30)).toBeUndefined();
        expect(swappedSetType.selectionRelationshipIndex?.exceptionalSubjects.get(30)).toEqual([75]);
        assertSourceMatchesEmptyView(swappedSetType, { elementVolume: 8, complete: true });

        const swappedSetOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),('bad',#32));`, '#3,#4', 'IFC4X3');
        expect(swappedSetOcc.selectionRelationshipIndex?.exceptionalSubjects.get(10)).toEqual([75]);
        assertSourceMatchesEmptyView(swappedSetOcc, { elementVolume: null, complete: false });

        const swappedSetOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),('bad',#32));`, '#3,#4', 'IFC4X3');
        assertSourceMatchesEmptyView(swappedSetOccWithType, { elementVolume: 20, complete: false });

        // 3. Non-plain set `(#32,1500)`.
        const strayNumType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),(#32,1500));`, '#3,#4', 'IFC4X3');
        expect(strayNumType.onDemandQuantityMap?.get(30)).toBeUndefined();
        expect(strayNumType.selectionRelationshipIndex?.exceptionalSubjects.get(30)).toEqual([75]);
        expect(hasDanglingDefinedTarget(strayNumType, 30)).toBe(false);
        expect(readCurrentTypeQuantities(strayNumType, 10, new MutablePropertyView(null, 'm')).status).toBe('available');
        assertSourceMatchesEmptyView(strayNumType, { elementVolume: 8, complete: true });

        const strayNumOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        expect(strayNumOcc.selectionRelationshipIndex?.exceptionalSubjects.get(10)).toEqual([75]);
        expect(hasDanglingDefinedTarget(strayNumOcc, 10)).toBe(false);
        assertSourceMatchesEmptyView(strayNumOcc, { elementVolume: null, complete: false });

        const strayNumOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        assertSourceMatchesEmptyView(strayNumOccWithType, { elementVolume: 20, complete: false });

        // 4. Non-plain typed value `IFCLABEL(#32)`. Only IFCPROPERTYSETDEFINITIONSET
        // is unwrapped, so every reader agrees it names no definition, as for
        // `IFCOTHERSET((#32))` and Rust's `get_refs` (#14169): no volume from it,
        // and no reader disagreement to mark the read incomplete.
        const typedValType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),IFCLABEL(#32));`, '#3,#4', 'IFC4X3');
        expect(typedValType.onDemandQuantityMap?.get(30)).toBeUndefined();
        expect(typedValType.selectionRelationshipIndex?.exceptionalSubjects.get(30)).toEqual([75]);
        assertSourceMatchesEmptyView(typedValType, { elementVolume: null, complete: true });

        const typedValOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),IFCLABEL(#32));`, '#3,#4', 'IFC4X3');
        expect(typedValOcc.selectionRelationshipIndex?.exceptionalSubjects.get(10)).toEqual([75]);
        assertSourceMatchesEmptyView(typedValOcc, { elementVolume: null, complete: true });

        const typedValOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),IFCLABEL(#32));`, '#3,#4', 'IFC4X3');
        assertSourceMatchesEmptyView(typedValOccWithType, { elementVolume: 20, complete: true });

        // 5. Malformed RelatedObjects `(#10,'bad'),#32` and `(#30,'bad'),#32`.
        const badRelatedType = await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30,'bad'),#32);`);
        expect(badRelatedType.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(badRelatedType, { elementVolume: null, complete: false });

        const badRelatedOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10,'bad'),#32);`);
        expect(badRelatedOcc.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(badRelatedOcc, { elementVolume: null, complete: false });

        const badRelatedOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10,'bad'),#32);`);
        expect(badRelatedOccWithType.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(badRelatedOccWithType, { elementVolume: null, complete: false });

        // 6. Null target on occurrence `(#10),$`.
        const nullTargetOcc = await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),$);`);
        expect(nullTargetOcc.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetOcc, { elementVolume: null, complete: false });

        const nullTargetOccWithType = await parse(`${occWithTypeFallbackBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),$);`);
        expect(nullTargetOccWithType.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetOccWithType, { elementVolume: null, complete: false });

        const nullTargetOccWithIndexed = await parse(`${occWithIndexedQsetBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#10),$);`);
        expect(nullTargetOccWithIndexed.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetOccWithIndexed, { elementVolume: 5, complete: false });

        // 7. Null target on type `(#31),$`.
        const nullTargetTypeBase = `#31=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#31);`;
        const nullTargetType = await parse(`${nullTargetTypeBase}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#31),$);`);
        expect(nullTargetType.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetType, { elementVolume: null, complete: false });

        const nullTargetTypeWithOwn = await parse(`${nullTargetTypeBase.replace('$,$,$,$,$,.STANDARD.', '(#32),$,$,$,$,.STANDARD.')}
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#31),$);`);
        expect(nullTargetTypeWithOwn.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetTypeWithOwn, { elementVolume: null, complete: false });

        const nullTargetTypeWithOccIndexed = await parse(`${nullTargetTypeBase}
#20=IFCELEMENTQUANTITY('qi',$,'Qto_Indexed',$,$,(#21));
#21=IFCQUANTITYVOLUME('NetVolume',$,#4,5.,$);
#22=IFCRELDEFINESBYPROPERTIES('ri',$,$,$,(#10),#20);
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#31),$);`);
        expect(nullTargetTypeWithOccIndexed.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        assertSourceMatchesEmptyView(nullTargetTypeWithOccIndexed, { elementVolume: 5, complete: false });

        // Control: unindexed IfcPropertySet keeps occurrence volumes complete on both paths.
        const unindexedPsetOcc = await parse(`${occWithIndexedQsetBase}
#45=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());
#75=IFCRELDEFINESBYPROPERTIES /* see (A */ ('g',$,$,$,(#10),#45);`);
        assertSourceMatchesEmptyView(unindexedPsetOcc, { elementVolume: 5, complete: true });

        // Legacy store without selectionRelationshipIndex agrees between source and empty-view paths.
        const legacyCommentType: IfcDataStore = { ...commentType, selectionRelationshipIndex: undefined };
        assertSourceMatchesEmptyView(legacyCommentType, { elementVolume: 8, complete: true });
        const legacyNullOcc: IfcDataStore = { ...nullTargetOcc, selectionRelationshipIndex: undefined };
        assertSourceMatchesEmptyView(legacyNullOcc, { elementVolume: null, complete: false });
    });

    // #13363 code review round 8 finding 2: undecodable IFCPROPERTYSET definitions do not break quantity reads.
    it('#13363 code review round 8 finding 2 ignores undecodable IFCPROPERTYSET definitions during quantity reads', async () => {
        const typeBase = `#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());`;

        const typeSetStore = corruptEntity(await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),(#40,#32));`), 40);
        const typeView = new MutablePropertyView(null, 'm');
        expect(readCurrentTypeQuantities(typeSetStore, 10, typeView)).toMatchObject({
            status: 'available',
            reason: null,
            value: {
                typeId: 30,
                quantities: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetVolume', value: 8 }] }],
            },
        });
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(typeSetStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }

        const occBase = `#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());`;

        const occSetStore = corruptEntity(await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),(#40,#32));`), 40);
        expect(quantitySetInventoryDiffers(occSetStore, [10], new MutablePropertyView(null, 'm'), [32])).toBe(false);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(occSetStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }

        const occSeparateStore = corruptEntity(await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('ro1',$,$,$,(#10),#40);
#76=IFCRELDEFINESBYPROPERTIES('ro2',$,$,$,(#10),#32);`), 40);
        expect(quantitySetInventoryDiffers(occSeparateStore, [10], new MutablePropertyView(null, 'm'), [32])).toBe(false);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(occSeparateStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
        }
    });

    // #13363 code review round 9 finding 2: view retypes decide whether an undecodable definition is a quantity set.
    it('#13363 code review round 9 finding 2 classifies unreadable definitions using view retypes', async () => {
        const typeBase = `#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());`;

        const typeSetStore = corruptEntity(await parse(`${typeBase}
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),(#40,#32));`), 40);
        const typeView = new MutablePropertyView(null, 'm');
        typeView.setEntityType(40, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(readCurrentTypeQuantities(typeSetStore, 10, typeView)).toMatchObject({
            status: 'unavailable',
            value: null,
        });
        expect(extractMaterialVolumes(typeSetStore, 10, typeView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });

        const occBase = `#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());`;

        const occSetStore = corruptEntity(await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),(#40,#32));`), 40);
        const occSetView = new MutablePropertyView(null, 'm');
        occSetView.setEntityType(40, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(quantitySetInventoryDiffers(occSetStore, [10], occSetView, [32])).toBe(true);
        expect(extractMaterialVolumes(occSetStore, 10, occSetView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });

        const occSeparateStore = corruptEntity(await parse(`${occBase}
#75=IFCRELDEFINESBYPROPERTIES('ro1',$,$,$,(#10),#40);
#76=IFCRELDEFINESBYPROPERTIES('ro2',$,$,$,(#10),#32);`), 40);
        const occSeparateView = new MutablePropertyView(null, 'm');
        occSeparateView.setEntityType(40, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(quantitySetInventoryDiffers(occSeparateStore, [10], occSeparateView, [32])).toBe(true);
        expect(extractMaterialVolumes(occSeparateStore, 10, occSeparateView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });

        const reverseTypeStore = corruptEntity(await parse(`${typeBase.replace("#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());", "#40=IFCELEMENTQUANTITY('q2',$,'Qto_Other',$,$,());")}
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),(#40,#32));`), 40);
        const reverseTypeView = new MutablePropertyView(null, 'm');
        reverseTypeView.setEntityType(40, 'IfcPropertySet', null, 'IfcElementQuantity');
        expect(readCurrentTypeQuantities(reverseTypeStore, 10, reverseTypeView)).toMatchObject({
            status: 'available',
            reason: null,
        });
        expect(extractMaterialVolumes(reverseTypeStore, 10, reverseTypeView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });

        const reverseOccStore = corruptEntity(await parse(`${occBase.replace("#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());", "#40=IFCELEMENTQUANTITY('q2',$,'Qto_Other',$,$,());")}
#75=IFCRELDEFINESBYPROPERTIES('ro1',$,$,$,(#10),#40);
#76=IFCRELDEFINESBYPROPERTIES('ro2',$,$,$,(#10),#32);`), 40);
        const reverseOccView = new MutablePropertyView(null, 'm');
        reverseOccView.setEntityType(40, 'IfcPropertySet', null, 'IfcElementQuantity');
        expect(quantitySetInventoryDiffers(reverseOccStore, [10], reverseOccView, [40, 32])).toBe(false);
    });

    // #13363 code review round 8 finding 3 (updated for round 11 finding 2): invalid complex groups report incomplete even without a width visitor.
    it('#13363 code review round 8 finding 3 reports unnamed and empty complex groups incomplete even when widths are not needed', async () => {
        const makeSingleMaterialBody = (complexLine: string, owned: boolean) => `#30=IFCWALLTYPE('t',$,'Type',$,$,${owned ? '(#32)' : '$'},$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${complexLine}
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);${owned ? '' : "\n#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#32);"}`;

        for (const owned of [true, false]) {
            const unnamedStore = await parse(makeSingleMaterialBody("#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'x',$,$);", owned));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(unnamedStore, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([8]);
            }
            expect(readCurrentTypeQuantities(unnamedStore, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                status: 'unavailable',
                value: null,
            });

            const emptyStore = await parse(makeSingleMaterialBody("#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(),'x',$,$);", owned));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(emptyStore, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([8]);
            }
            expect(readCurrentTypeQuantities(emptyStore, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                status: 'unavailable',
                value: null,
            });
        }

        const sharedBody = `#13=IFCWALL('w13',$,'Wall13',$,$,$,$,$,$);
${constituents('$', '$').replace('(#10),#50', '(#13),#50')}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a-single',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10,#13),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'x',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`;

        for (const order of [[10, 13], [13, 10]] as const) {
            const sharedStore = await parse(sharedBody);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const results = new Map(order.map(id => [id, extractMaterialVolumes(sharedStore, id, view)] as const));
                expect(results.get(10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(results.get(13)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            }
        }
    });

    // #13363 code review round 9 finding 1: complex-only sets still claim their identity when complex visits are skipped.
    it('#13363 code review round 9 finding 1 keeps owned and related complex-only set identities ahead of broken duplicates without a visitor', async () => {
        const ownedBody = `#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#50=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,('bad'));
#51=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#50);`;

        const ownedStore = await parse(ownedBody);
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            const sourceResult = extractMaterialVolumes(ownedStore, 10);
            expect(sourceResult).toMatchObject({ elementVolume: null, volumeSource: null, complete: true });
            // #13363 code review round 12 finding 2 checks child decodability once without collecting values.
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 62)).toHaveLength(1);
        } finally {
            decode.mockRestore();
        }
        expect(extractMaterialVolumes(ownedStore, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
            elementVolume: null,
            volumeSource: null,
            complete: true,
        });
        expect(readCurrentTypeQuantities(ownedStore, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
            status: 'unavailable',
            value: null,
        });

        const distinctStore = await parse(ownedBody.replace("#50=IFCELEMENTQUANTITY('g'", "#50=IFCELEMENTQUANTITY('g2'"));
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(distinctStore, 10, view).complete).toBe(false);
        }

        const relatedStore = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#50=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,('bad'));
#52=IFCRELDEFINESBYPROPERTIES('rp1',$,$,$,(#30),#32);
#51=IFCRELDEFINESBYPROPERTIES('rp2',$,$,$,(#30),#50);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(relatedStore, 10, view)).toMatchObject({
                elementVolume: null,
                volumeSource: null,
                complete: true,
            });
        }
    });

    // #13363 code review round 10 finding 1: require a valid complex group header before claiming set identity without a visitor.
    it('#13363 code review round 10 finding 1 requires a valid complex group header before claiming set identity without a visitor', async () => {
        const makeBody = (complexLine: string, owned: boolean) => `#30=IFCWALLTYPE('t',$,'Type',$,$,${owned ? '(#32)' : '$'},$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${complexLine}
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#50=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,('bad'));${owned ? '' : "\n#52=IFCRELDEFINESBYPROPERTIES('rp1',$,$,$,(#30),#32);"}
#51=IFCRELDEFINESBYPROPERTIES('rp2',$,$,$,(#30),#50);`;

        for (const owned of [true, false]) {
            const unnamedStore = await parse(makeBody("#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'Part',$,$);", owned));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(unnamedStore, 10, view)).toMatchObject({
                    elementVolume: null,
                    volumeSource: null,
                    complete: false,
                });
            }

            const emptyStore = await parse(makeBody("#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(),'Part',$,$);", owned));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(emptyStore, 10, view)).toMatchObject({
                    elementVolume: null,
                    volumeSource: null,
                    complete: false,
                });
            }

            const corruptStore = corruptEntity(
                await parse(makeBody("#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);", owned)),
                60,
            );
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(corruptStore, 10, view)).toMatchObject({
                    elementVolume: null,
                    volumeSource: null,
                    complete: false,
                });
            }
        }
    });

    // #13363 code review round 11 finding 1: validComplexGroup also requires resolving positive integer child refs without decoding children.
    it('#13363 code review round 11 finding 1 requires valid existing complex child refs before claiming set identity without a visitor', async () => {
        const makeBody = (complexLine: string, owned: boolean) => `#30=IFCWALLTYPE('t',$,'Type',$,$,${owned ? '(#32)' : '$'},$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${complexLine}
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#50=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,('bad'));${owned ? '' : "\n#52=IFCRELDEFINESBYPROPERTIES('rp1',$,$,$,(#30),#32);"}
#51=IFCRELDEFINESBYPROPERTIES('rp2',$,$,$,(#30),#50);`;

        for (const owned of [true, false]) {
            for (const complexLine of [
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('bad'),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#999),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#0),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('#62x'),'Part',$,$);",
            ]) {
                const store = await parse(makeBody(complexLine, owned));
                for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                    expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
                        elementVolume: null,
                        volumeSource: null,
                        complete: false,
                    });
                }
            }

            const literalRefStore = await parse(makeBody("#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('#62'),'Part',$,$);", owned));
            expect(extractMaterialVolumes(literalRefStore, 10)).toMatchObject({
                elementVolume: null,
                volumeSource: null,
                complete: false,
            });
        }

        const validStore = await parse(makeBody("#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);", true));
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(validStore, 10)).toMatchObject({
                elementVolume: null,
                volumeSource: null,
                complete: true,
            });
            // #13363 code review round 12 finding 2 checks child decodability once without collecting values.
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 62)).toHaveLength(1);
        } finally {
            decode.mockRestore();
        }

        const createdChildView = new MutablePropertyView(null, 'm');
        createdChildView.setExpressIdWatermark(1000);
        const child = createdChildView.createEntity('IFCQUANTITYLENGTH', ['Width', null, null, 125, null]);
        createdChildView.setPositionalAttribute(60, 2, [child.expressId]);
        expect(extractMaterialVolumes(validStore, 10, createdChildView)).toMatchObject({
            elementVolume: null,
            volumeSource: null,
            complete: true,
        });
    });

    // #13363 code review round 11 finding 2: invalid complex groups report missing members without a visitor too.
    it('#13363 code review round 11 finding 2 reports invalid complex groups as missing without a visitor', async () => {
        const makeTypeBody = (complexLine: string, owned: boolean, needsWidths: boolean) => `${needsWidths ? constituents('$', '$') : "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);"}
#30=IFCWALLTYPE('t',$,'Type',$,$,${owned ? '(#32)' : '$'},$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${complexLine}
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);${owned ? '' : "\n#52=IFCRELDEFINESBYPROPERTIES('rp1',$,$,$,(#30),#32);"}`;

        for (const owned of [true, false]) {
            for (const complexLine of [
                "#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('bad'),'Part',$,$);",
                "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#999),'Part',$,$);",
            ]) {
                for (const needsWidths of [false, true]) {
                    const store = await parse(makeTypeBody(complexLine, owned, needsWidths));
                    for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
                            elementVolume: null,
                            volumeSource: null,
                            complete: false,
                        });
                    }
                    expect(readCurrentTypeQuantities(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                        status: 'unavailable',
                        value: null,
                    });
                }
            }
        }

        for (const needsWidths of [false, true]) {
            const occStore = await parse(`${needsWidths ? constituents('$', '$') : "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);"}
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#52=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(occStore, 10, view)).toMatchObject({
                    elementVolume: null,
                    volumeSource: null,
                    complete: false,
                });
            }
        }
    });

    // #13363 code review round 12 finding 1: accept '#id' string tokens in HasQuantities only from view edits or created rows.
    it('#13363 code review round 12 finding 1 rejects source string ref tokens in HasQuantities with a view', async () => {
        const makeBody = (kind: 'type-owned' | 'type-related' | 'occurrence', needsWidths: boolean) => {
            const mat = needsWidths ? constituents('$', '$') : "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);";
            const widths = needsWidths
                ? "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('#62'),'Layer',$,$);\n#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);\n#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);\n#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);"
                : "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,('#62'),'Layer',$,$);\n#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);";
            const qrefs = needsWidths ? '#33,#60,#61' : '#33,#60';
            if (kind === 'occurrence') {
                return `${mat}
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(${qrefs}));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
${widths}`;
            }
            return `${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,${kind === 'type-owned' ? '(#32)' : '$'},$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(${qrefs}));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${kind === 'type-related' ? "#35=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#32);\n" : ''}${widths}`;
        };

        for (const kind of ['type-owned', 'type-related', 'occurrence'] as const) {
            for (const needsWidths of [false, true]) {
                const store = await parse(makeBody(kind, needsWidths));
                const renamedView = new MutablePropertyView(null, 'm');
                renamedView.setPositionalAttribute(60, 0, 'Renamed');
                for (const view of [undefined, new MutablePropertyView(null, 'm'), renamedView]) {
                    expect(extractMaterialVolumes(store, 10, view)).toMatchObject({
                        elementVolume: 8,
                        volumeSource: 'NetVolume',
                        complete: false,
                    });
                }
                if (kind !== 'occurrence') {
                    expect(readCurrentTypeQuantities(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                        status: 'unavailable',
                        value: null,
                    });
                }

                // A view edit to HasQuantities itself accepts '#id' tokens.
                const editedView = new MutablePropertyView(null, 'm');
                editedView.setPositionalAttribute(60, 2, ['#62']);
                const editedResult = extractMaterialVolumes(store, 10, editedView);
                expect(editedResult).toMatchObject({
                    elementVolume: 8,
                    volumeSource: 'NetVolume',
                    complete: true,
                });
                if (needsWidths) {
                    expect(editedResult.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
                }

                // A view-created complex group also accepts '#id' tokens.
                const createdView = new MutablePropertyView(null, 'm');
                createdView.setExpressIdWatermark(1000);
                const created = createdView.createEntity('IFCPHYSICALCOMPLEXQUANTITY', ['Skin', null, ['#62'], 'Layer', null, null]);
                createdView.setPositionalAttribute(32, 5, needsWidths ? [33, created.expressId, 61] : [33, created.expressId]);
                const createdResult = extractMaterialVolumes(store, 10, createdView);
                expect(createdResult).toMatchObject({
                    elementVolume: 8,
                    volumeSource: 'NetVolume',
                    complete: true,
                });
                if (needsWidths) {
                    expect(createdResult.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
                }
            }
        }
    });

    // #13363 code review round 12 finding 2: no-visitor check enforces child budget and decodability like the visitor path.
    it('#13363 code review round 12 finding 2 enforces child ref budget and readability without a visitor', async () => {
        const halfBudgetRefs = Array(2_050).fill('#62').join(',');
        const makeBudgetBody = (kind: 'type-owned' | 'type-related' | 'occurrence', mat: string, volumeValue: string) => {
            const widths = `#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${halfBudgetRefs}),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(${halfBudgetRefs}),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`;
            if (kind === 'occurrence') {
                return `${mat}
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,${volumeValue},$);
#35=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
${widths}`;
            }
            return `${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,${kind === 'type-owned' ? '(#32)' : '$'},$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,${volumeValue},$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${kind === 'type-related' ? "#35=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#32);\n" : ''}${widths}`;
        };

        for (const [mat, expectedVol] of [
            ["#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);", '4.'],
            [constituents('0.75', '0.25'), '4.'],
            [constituents('$', '$'), '4.'],
        ] as const) {
            const occStore = await parse(makeBudgetBody('occurrence', mat, expectedVol));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(occStore, 10, view)).toMatchObject({
                    elementVolume: 4,
                    volumeSource: 'NetVolume',
                    complete: false,
                });
            }
        }

        for (const kind of ['type-owned', 'type-related'] as const) {
            for (const mat of ["#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);", constituents('$', '$')]) {
                const typeStore = await parse(makeBudgetBody(kind, mat, '8.'));
                for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                    expect(extractMaterialVolumes(typeStore, 10, view)).toMatchObject({
                        elementVolume: 8,
                        volumeSource: 'NetVolume',
                        complete: false,
                    });
                }
                expect(readCurrentTypeQuantities(typeStore, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                    status: 'unavailable',
                });
            }
        }

        const filler = Array.from({ length: 4_092 }, (_, i) => `#${1000 + i}=IFCQUANTITYCOUNT('C${i}',$,$,1.,$);`).join('\n');
        const fillerRefs = Array.from({ length: 4_092 }, (_, i) => `#${1000 + i}`).join(',');
        for (const mat of ["#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);", constituents('$', '$')]) {
            const tightStore = await parse(`${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60,#61,${fillerRefs}));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);
${filler}`);
            const tightEmptyView = extractMaterialVolumes(tightStore, 10, new MutablePropertyView(null, 'm'));
            expect(tightEmptyView).toMatchObject({
                elementVolume: 8,
                complete: false,
            });
            expect(extractMaterialVolumes(tightStore, 10)).toEqual(tightEmptyView);
        }

        const overBudgetRefs = Array(4_097).fill('#62').join(',');
        for (const mat of ["#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);", constituents('$', '$')]) {
            const rejectedDupStore = await parse(`${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);
#36=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#38));
#37=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#36);
#38=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${overBudgetRefs}),'Layer',$,$);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(rejectedDupStore, 10, view)).toMatchObject({
                    elementVolume: 8,
                    complete: true,
                });
            }
        }

        const makeCorruptBody = (kind: 'type-owned' | 'type-related' | 'occurrence', needsWidths: boolean) => {
            const mat = needsWidths ? constituents('$', '$') : "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);";
            const widths = needsWidths
                ? "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);\n#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#63),'Layer',$,$);\n#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);\n#63=IFCQUANTITYLENGTH('Width',$,$,375.,$);"
                : "#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Layer',$,$);\n#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);";
            const qrefs = needsWidths ? '#33,#60,#61' : '#33,#60';
            if (kind === 'occurrence') {
                return `${mat}
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(${qrefs}));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
${widths}`;
            }
            return `${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,${kind === 'type-owned' ? '(#32)' : '$'},$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(${qrefs}));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
${kind === 'type-related' ? "#35=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),#32);\n" : ''}${widths}`;
        };

        for (const kind of ['type-owned', 'type-related', 'occurrence'] as const) {
            for (const needsWidths of [false, true]) {
                const corruptChildStore = corruptEntity(await parse(makeCorruptBody(kind, needsWidths)), 62);
                for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                    expect(extractMaterialVolumes(corruptChildStore, 10, view)).toMatchObject({
                        elementVolume: 8,
                        volumeSource: 'NetVolume',
                        complete: false,
                    });
                }
            }
        }

        for (const needsWidths of [false, true]) {
            const mat = needsWidths ? constituents('$', '$') : "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);";
            const complexOnlyCorrupt = corruptEntity(await parse(`${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#60));
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#50=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,('bad'));
#51=IFCRELDEFINESBYPROPERTIES('rp2',$,$,$,(#30),#50);`), 62);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(complexOnlyCorrupt, 10, view).complete).toBe(false);
            }

            const nestedCorrupt = corruptEntity(await parse(`${mat}
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#61),'Part',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Inner',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`), 61);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(nestedCorrupt, 10, view).complete).toBe(false);
            }
        }

        // No-visitor readability checks must not resolve child explicit units.
        const explicitUnitStore = await parse(`#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#33,#60));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,#5,125.,$);`);
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(explicitUnitStore, 10)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 62)).toHaveLength(1);
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 5)).toHaveLength(0);
        } finally {
            decode.mockRestore();
        }
    });

    // #13363 code review round 12 finding 3: cache occurrence complex group validity per setId per store and revision.
    it('#13363 code review round 12 finding 3 caches occurrence complex group validity per set and revision', async () => {
        const store = await parse(`#13=IFCWALL('w13',$,'Wall13',$,$,$,$,$,$);
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,#13),#11);
#20=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#22,#60));
#21=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10,#13),#20);
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`);

        const sourceDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(extractMaterialVolumes(store, 13)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(sourceDecode.mock.calls.filter(([ref]) => ref.expressId === 60)).toHaveLength(1);
            expect(sourceDecode.mock.calls.filter(([ref]) => ref.expressId === 62)).toHaveLength(1);
        } finally {
            sourceDecode.mockRestore();
        }

        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        const posSpy = vi.spyOn(view, 'getPositionalMutationsForEntity');
        try {
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(posSpy.mock.calls.filter(([id]) => id === 60 || id === 62)).toHaveLength(0);
        } finally {
            posSpy.mockRestore();
        }
        view.setPositionalAttribute(60, 2, ['#999']);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
        view.setPositionalAttribute(60, 2, ['#62']);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });

        for (const invalidStore of [
            corruptEntity(store, 60),
            corruptEntity(store, 62),
            await parse(`#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCELEMENTQUANTITY('g',$,'Qto_A',$,$,(#22,#60));
#21=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#20);
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY($,$,(#62),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`),
        ]) {
            const invalidDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
            try {
                expect(extractMaterialVolumes(invalidStore, 10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(extractMaterialVolumes(invalidStore, 10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
                expect(invalidDecode.mock.calls.filter(([ref]) => ref.expressId === 60).length).toBeLessThanOrEqual(1);
            } finally {
                invalidDecode.mockRestore();
            }
        }

        const bigRefs = Array(2_500).fill('#62').join(',');
        const budgetStore = await parse(`#13=IFCWALL('w13',$,'Wall13',$,$,$,$,$,$);
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,#13),#11);
#20=IFCELEMENTQUANTITY('g1',$,'Qto_A',$,$,(#22,#60));
#21=IFCELEMENTQUANTITY('g2',$,'Qto_B',$,$,(#23,#61));
#24=IFCRELDEFINESBYPROPERTIES('r1',$,$,$,(#10),#20);
#25=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10,#13),#21);
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#23=IFCQUANTITYVOLUME('GrossVolume',$,#4,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${bigRefs}),'Part',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${bigRefs}),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`);
        for (const currentView of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(budgetStore, 10, currentView)).toMatchObject({ elementVolume: 8, complete: false });
            expect(extractMaterialVolumes(budgetStore, 13, currentView)).toMatchObject({ elementVolume: 8, complete: true });
            expect(extractMaterialVolumes(budgetStore, 10, currentView)).toMatchObject({ elementVolume: 8, complete: false });
        }
    });

    // #13363 code review round 13 finding 1: enforce combined child ref budget immediately without a visitor.
    it('#13363 code review round 13 finding 1 enforces combined child ref budget immediately without a visitor', async () => {
        const setCount = 10;
        const perSetChildren = 600;
        const lines: string[] = [
            "#13=IFCWALL('w13',$,'Wall13',$,$,$,$,$,$);",
            "#14=IFCWALL('w14',$,'Wall14',$,$,$,$,$,$);",
            "#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,#13,#14),#11);",
        ];
        for (let i = 0; i < setCount; i++) {
            const setId = 200 + i;
            const groupId = 300 + i;
            const memberId = 400 + i;
            const baseChild = 1000 + i * perSetChildren;
            const childRefs: string[] = [];
            for (let j = 0; j < perSetChildren; j++) {
                const childId = baseChild + j;
                childRefs.push(`#${childId}`);
                lines.push(`#${childId}=IFCQUANTITYLENGTH('Width_${i}_${j}',$,$,125.,$);`);
            }
            lines.push(i === setCount - 1
                ? `#${memberId}=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);`
                : `#${memberId}=IFCQUANTITYCOUNT('Count_${i}',$,$,1.,$);`);
            lines.push(`#${groupId}=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${childRefs.join(',')}),'Part',$,$);`);
            lines.push(`#${setId}=IFCELEMENTQUANTITY('g${i}',$,'Qto_${i}',$,$,(#${memberId},#${groupId}));`);
        }
        const allSets = Array.from({ length: setCount }, (_, i) => `#${200 + i}`).join(',');
        const cachedPrefixPlusNext = [0, 1, 2, 3, 4, 5, 7].map(i => `#${200 + i}`).join(',');
        lines.push(`#501=IFCRELDEFINESBYPROPERTIES('r10',$,$,$,(#10),(${allSets}));`);
        lines.push(`#502=IFCRELDEFINESBYPROPERTIES('r13',$,$,$,(#13),#206);`);
        lines.push(`#503=IFCRELDEFINESBYPROPERTIES('r14',$,$,$,(#14),(${cachedPrefixPlusNext}));`);
        const body = lines.join('\n');

        // Source path
        const sourceStore = await parse(body);
        const sourceDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(sourceStore, 10)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(sourceDecode.mock.calls.filter(([ref]) => ref.expressId >= 1000)).toHaveLength(3_600);
            expect(sourceDecode.mock.calls.filter(([ref]) => ref.expressId >= 300 && ref.expressId < 400).length).toBeLessThanOrEqual(7);
            expect(extractMaterialVolumes(sourceStore, 13)).toMatchObject({ complete: true });
        } finally {
            sourceDecode.mockRestore();
        }
        const sourceCachedDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(sourceStore, 14)).toMatchObject({ complete: false });
            expect(sourceCachedDecode.mock.calls.filter(([ref]) => ref.expressId >= 1000)).toHaveLength(0);
        } finally {
            sourceCachedDecode.mockRestore();
        }

        const corruptSourceStore = corruptEntity(await parse(body), 1000 + 6 * perSetChildren);
        const corruptSourceDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(corruptSourceStore, 10)).toMatchObject({ elementVolume: 8, complete: false });
            expect(corruptSourceDecode.mock.calls.filter(([ref]) => ref.expressId >= 1000).length).toBeLessThanOrEqual(4_096);
            expect(extractMaterialVolumes(corruptSourceStore, 13)).toMatchObject({ complete: false });
        } finally {
            corruptSourceDecode.mockRestore();
        }

        // Native view path
        const view = new MutablePropertyView(null, 'm');
        const viewLookup = vi.spyOn(view, 'getPositionalMutationsForEntity');
        try {
            expect(extractMaterialVolumes(sourceStore, 10, view)).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(viewLookup.mock.calls.filter(([id]) => id >= 1000)).toHaveLength(3_600);
            expect(extractMaterialVolumes(sourceStore, 13, view)).toMatchObject({ complete: true });
        } finally {
            viewLookup.mockRestore();
        }
        const viewCachedLookup = vi.spyOn(view, 'getPositionalMutationsForEntity');
        try {
            expect(extractMaterialVolumes(sourceStore, 14, view)).toMatchObject({ complete: false });
            expect(viewCachedLookup.mock.calls.filter(([id]) => id >= 1000)).toHaveLength(0);
        } finally {
            viewCachedLookup.mockRestore();
        }

        const corruptNativeView = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(corruptSourceStore, 10, corruptNativeView)).toMatchObject({ elementVolume: 8, complete: false });
        expect(extractMaterialVolumes(corruptSourceStore, 13, corruptNativeView)).toMatchObject({ complete: false });

        // Native totalMembers() seeding
        const set1ChildRefs = Array(4_085).fill('#62').join(',');
        const set2MemberLines = Array.from({ length: 9 }, (_, i) => `#${701 + i}=IFCQUANTITYCOUNT('C${i}',$,$,1.,$);`).join('\n');
        const set2MemberRefs = Array.from({ length: 9 }, (_, i) => `#${701 + i}`).join(',');
        const set2ChildLines = Array.from({ length: 5 }, (_, i) => `#${7001 + i}=IFCQUANTITYLENGTH('W${i}',$,$,125.,$);`).join('\n');
        const set2ChildRefs = Array.from({ length: 5 }, (_, i) => `#${7001 + i}`).join(',');
        const totalMembersStore = await parse(`#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCELEMENTQUANTITY('g1',$,'Qto_1',$,$,(#22,#60));
#21=IFCELEMENTQUANTITY('g2',$,'Qto_2',$,$,(${set2MemberRefs},#61));
#24=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),(#20,#21));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${set1ChildRefs}),'Part',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${set2ChildRefs}),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);
${set2MemberLines}
${set2ChildLines}`);
        const totalView = new MutablePropertyView(null, 'm');
        const totalLookup = vi.spyOn(totalView, 'getPositionalMutationsForEntity');
        let totalViewResult: ReturnType<typeof extractMaterialVolumes>;
        try {
            totalViewResult = extractMaterialVolumes(totalMembersStore, 10, totalView);
            expect(totalViewResult).toMatchObject({ elementVolume: 8, complete: false });
            expect(totalLookup.mock.calls.filter(([id]) => id >= 7001 && id <= 7005)).toHaveLength(0);
        } finally {
            totalLookup.mockRestore();
        }
        const totalSourceDecode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(totalMembersStore, 10)).toEqual(totalViewResult);
            expect(totalSourceDecode.mock.calls.filter(([ref]) => ref.expressId >= 7001 && ref.expressId <= 7005)).toHaveLength(0);
        } finally {
            totalSourceDecode.mockRestore();
        }
    });

    // #13363 code review round 10 finding 2: use point type-mutation lookup when available instead of copying the map.
    it('#13363 code review round 10 finding 2 uses point type mutation lookup when available', async () => {
        const store = corruptEntity(await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),(#40,#32));`), 40);

        const view = new MutablePropertyView(null, 'm');
        view.setEntityType(40, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(quantitySetInventoryDiffers(store, [10], view, [32])).toBe(true);

        const getTypeMutationsSpy = vi.spyOn(view, 'getTypeMutations');
        const getEntityTypeMutationSpy = vi.spyOn(view, 'getEntityTypeMutation');
        try {
            expect(quantitySetInventoryDiffers(store, [10], view, [32])).toBe(true);
            expect(getTypeMutationsSpy).not.toHaveBeenCalled();
            expect(getEntityTypeMutationSpy).toHaveBeenCalledWith(40);
        } finally {
            getTypeMutationsSpy.mockRestore();
            getEntityTypeMutationSpy.mockRestore();
        }

        const uneditedView = new MutablePropertyView(null, 'm');
        expect(quantitySetInventoryDiffers(store, [10], uneditedView, [32])).toBe(false);
        const uneditedMapSpy = vi.spyOn(uneditedView, 'getTypeMutations');
        try {
            expect(quantitySetInventoryDiffers(store, [10], uneditedView, [32])).toBe(false);
            expect(uneditedMapSpy).not.toHaveBeenCalled();
        } finally {
            uneditedMapSpy.mockRestore();
        }

        const fallbackView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getAttributeOverrideEntityIds: () => [],
            getTombstones: () => new Set(),
            getTypeMutations: () => new Map([[40, { newType: 'IfcElementQuantity' }]]),
        };
        expect(quantitySetInventoryDiffers(store, [10], fallbackView, [32])).toBe(true);
    });

    // #13363 code review round 10 finding 3: a stray retype on a missing EntityRef must not hide an unreadable set id.
    it('#13363 code review round 10 finding 3 keeps quantitySetInventoryDiffers conservative on stray retypes for missing refs', async () => {
        const store = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);`);

        const view = new MutablePropertyView(null, 'm');
        view.setEntityType(999, 'IfcPropertySet', null, 'IfcElementQuantity');
        expect(quantitySetInventoryDiffers(store, [10], view, [32, 999])).toBe(true);

        const fallbackView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getAttributeOverrideEntityIds: () => [],
            getTombstones: () => new Set(),
            getTypeMutations: () => new Map([[999, { newType: 'IfcPropertySet' }]]),
        };
        expect(quantitySetInventoryDiffers(store, [10], fallbackView, [32, 999])).toBe(true);
    });

    // #13363 code review round 11 finding 3: appendUnreadableDefinitions treats missing-ref targets conservatively like quantitySetInventoryDiffers.
    it('#13363 code review round 11 finding 3 preserves unreadable missing-ref targets in appendUnreadableDefinitions', async () => {
        const occStore = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),(#32,#999));`, '#3,#4', 'IFC4X3');

        for (const nextType of ['IfcElementQuantity', 'IfcPropertySet', null] as const) {
            const view = new MutablePropertyView(null, 'm');
            if (nextType) view.setEntityType(999, nextType, null, 'IfcPropertySet');
            expect(readRelation(occStore, 75, view)?.targets).toEqual([32, 999]);
            expect(quantitySetInventoryDiffers(occStore, [10], view, [32])).toBe(true);
            expect(extractMaterialVolumes(occStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }

        const typeStore = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#30),(#32,#999));`, '#3,#4', 'IFC4X3');
        const typeView = new MutablePropertyView(null, 'm');
        typeView.setEntityType(999, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(readRelation(typeStore, 75, typeView)?.targets).toEqual([32, 999]);
        expect(resolveCurrentTypeRelationships(typeStore, typeView).definitionsOf(30)).toEqual([32, 999]);
        expect(readCurrentTypeQuantities(typeStore, 10, typeView)).toMatchObject({
            status: 'unavailable',
            value: null,
        });
        expect(extractMaterialVolumes(typeStore, 10, typeView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });

        const editStore = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);`);
        const editView = new MutablePropertyView(null, 'm');
        editView.setPositionalAttribute(75, 5, [32, 999]);
        editView.setEntityType(999, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(readRelation(editStore, 75, editView)?.targets).toEqual([32, 999]);
        expect(quantitySetInventoryDiffers(editStore, [10], editView, [32])).toBe(true);

        const strayStore = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#75=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        const strayView = new MutablePropertyView(null, 'm');
        expect(readRelation(strayStore, 75, strayView)?.targets).toEqual([32]);
        expect(quantitySetInventoryDiffers(strayStore, [10], strayView, [32])).toBe(false);
    });

    // #13363 code review round 8 finding 4: decode errors on retryTypeRows are caught and treated conservatively as dangling.
    it('#13363 code review round 8 finding 4 treats getEntity throws on retryTypeRows as conservatively dangling', async () => {
        const base = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),#32);`);
        const retryStore: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
            getEntity: id => {
                if (id === 75) throw new Error('corrupt retry row');
                return base.getEntity(id);
            },
        };
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(retryStore, 10, view)).toBe(true);
            expect(extractMaterialVolumes(retryStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }
    });

    it('treats null-returning getEntity on corrupted unindexed rows as conservatively dangling (#13363)', async () => {
        const corruptWithRealExtractor = (base: IfcDataStore, entityId: number): IfcDataStore => {
            const ref = base.entityIndex.byId.get(entityId);
            if (!ref) throw new Error(`Missing EntityRef for #${entityId}`);
            const byId = new Map(base.entityIndex.byId);
            byId.set(entityId, { ...ref, byteOffset: base.source.length + 10, byteLength: 5 });
            const entityIndex = { ...base.entityIndex, byId };
            const entitySource = new BufferEntitySource(base.source, entityIndex);
            return {
                ...base,
                entityIndex,
                getEntity: id => entitySource.getEntity(id),
            };
        };

        const retryBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),#32);`);
        const corruptedRetry = corruptWithRealExtractor(retryBase, 75);
        const retryStore: IfcDataStore = {
            ...corruptedRetry,
            selectionRelationshipIndex: {
                ...corruptedRetry.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [75],
            },
        };
        expect(retryStore.getEntity(75)).toBeNull();
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(retryStore, 10, view)).toBe(true);
            expect(extractMaterialVolumes(retryStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }
        expect(extractMaterialVolumes(retryStore, 10)).toEqual(
            extractMaterialVolumes(retryStore, 10, new MutablePropertyView(null, 'm')),
        );

        const legacyBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        const corruptedLegacy = corruptWithRealExtractor(legacyBase, 75);
        const legacyStore: IfcDataStore = {
            ...corruptedLegacy,
            selectionRelationshipIndex: undefined,
        };
        expect(legacyStore.getEntity(75)).toBeNull();
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(hasDanglingDefinedTarget(legacyStore, 10, view)).toBe(true);
            expect(extractMaterialVolumes(legacyStore, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
        }
        expect(extractMaterialVolumes(legacyStore, 10)).toEqual(
            extractMaterialVolumes(legacyStore, 10, new MutablePropertyView(null, 'm')),
        );
    });

    // #13363 code review round 10 finding 4: respect view retypes on unindexed relationship rows in hasUnindexedDanglingTarget.
    it('#13363 code review round 10 finding 4 respects view retypes on unindexed relationship rows', async () => {
        const retypedInBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYTYPE('rx',$,$,$,(#10),#999);`);
        const retypedInStore: IfcDataStore = {
            ...retypedInBase,
            selectionRelationshipIndex: {
                ...retypedInBase.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
        };
        const mutView = new MutablePropertyView(null, 'm');
        mutView.setEntityType(75, 'IfcRelDefinesByProperties', null, 'IfcRelDefinesByType');
        const partialInView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getTypeMutations: () => new Map([[75, { newType: 'IfcRelDefinesByProperties' }]]),
        };
        for (const view of [mutView, partialInView]) {
            expect(hasDanglingDefinedTarget(retypedInStore, 10, view)).toBe(true);
            expect(extractMaterialVolumes(retypedInStore, 10, view).complete).toBe(false);
        }

        const retypedOutBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),(#999,'bad'));`, '#3,#4', 'IFC4X3');
        const retypedOutStore: IfcDataStore = {
            ...retypedOutBase,
            selectionRelationshipIndex: {
                ...retypedOutBase.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
            getEntity: id => {
                if (id === 75) throw new Error('corrupt retry row');
                return retypedOutBase.getEntity(id);
            },
        };
        const partialOutView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getTypeMutations: () => new Map([[75, { newType: 'IfcWall' }]]),
        };
        expect(hasDanglingDefinedTarget(retypedOutStore, 10, partialOutView)).toBe(false);
        expect(extractMaterialVolumes(retypedOutStore, 10, partialOutView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
    });

    // #13363 code review round 11 finding 4: defined-set-order routes all retype lookups through entityTypeMutation.
    it('#13363 code review round 11 finding 4 routes defined-set-order retypes through entityTypeMutation', async () => {
        const retypedInBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYTYPE('rx',$,$,$,(#10),#999);`);
        const retypedInStore: IfcDataStore = {
            ...retypedInBase,
            selectionRelationshipIndex: {
                ...retypedInBase.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
        };
        const pointOnlyInView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getEntityTypeMutation: id => id === 75 ? { newType: 'IfcRelDefinesByProperties' } : null,
        };
        expect(hasDanglingDefinedTarget(retypedInStore, 10, pointOnlyInView)).toBe(true);
        expect(extractMaterialVolumes(retypedInStore, 10, pointOnlyInView).complete).toBe(false);

        const spyView = new MutablePropertyView(null, 'm');
        spyView.setEntityType(75, 'IfcRelDefinesByProperties', null, 'IfcRelDefinesByType');
        const pointSpy = vi.spyOn(spyView, 'getEntityTypeMutation');
        try {
            expect(hasDanglingDefinedTarget(retypedInStore, 10, spyView)).toBe(true);
            expect(pointSpy).toHaveBeenCalledWith(75);
        } finally {
            pointSpy.mockRestore();
        }

        const retypedOutBase = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),(#999,'bad'));`, '#3,#4', 'IFC4X3');
        const retypedOutStore: IfcDataStore = {
            ...retypedOutBase,
            selectionRelationshipIndex: {
                ...retypedOutBase.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
            getEntity: id => {
                if (id === 75) throw new Error('corrupt retry row');
                return retypedOutBase.getEntity(id);
            },
        };
        const pointOnlyOutView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getEntityTypeMutation: id => id === 75 ? { newType: 'IfcWall' } : null,
        };
        expect(hasDanglingDefinedTarget(retypedOutStore, 10, pointOnlyOutView)).toBe(false);
        const outSpyView = new MutablePropertyView(null, 'm');
        outSpyView.setEntityType(75, 'IfcWall', null, 'IfcRelDefinesByProperties');
        const outPointSpy = vi.spyOn(outSpyView, 'getEntityTypeMutation');
        try {
            expect(hasDanglingDefinedTarget(retypedOutStore, 10, outSpyView)).toBe(false);
            expect(outPointSpy).toHaveBeenCalledWith(75);
        } finally {
            outPointSpy.mockRestore();
        }
        expect(extractMaterialVolumes(retypedOutBase, 10, outSpyView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });

        const indexedStore = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),#999);`);
        expect(hasDanglingDefinedTarget(indexedStore, 10, pointOnlyOutView)).toBe(false);

        const cleanStore = await parse(occurrenceModel);
        const createdRow = { expressId: 80, type: 'IFCRELDEFINESBYTYPE', attributes: ['g', null, null, null, [10], [999]] };
        const pointOnlyCreatedView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [createdRow],
            getNewEntity: id => id === 80 ? createdRow : null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getEntityTypeMutation: id => id === 80 ? { newType: 'IfcRelDefinesByProperties' } : null,
        };
        expect(hasDanglingDefinedTarget(cleanStore, 10, pointOnlyCreatedView)).toBe(true);
        const fallbackCreatedView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [createdRow],
            getNewEntity: id => id === 80 ? createdRow : null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getTypeMutations: () => new Map([[80, { newType: 'IfcRelDefinesByProperties' }]]),
        };
        expect(hasDanglingDefinedTarget(cleanStore, 10, fallbackCreatedView)).toBe(true);

        const strayStore = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),(#32,1500));`, '#3,#4', 'IFC4X3');
        const pointOnlyTargetEditView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getAttributeOverrideEntityIds: () => [75],
            getEntityTypeMutation: id => id === 75 ? { newType: 'IfcRelDefinesByProperties' } : null,
        };
        expect(hasDanglingDefinedTarget(strayStore, 10, pointOnlyTargetEditView)).toBe(true);
        const fallbackTargetEditView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
            getAttributeOverrideEntityIds: () => [75],
            getTypeMutations: () => new Map([[75, { newType: 'IfcRelDefinesByProperties' }]]),
        };
        expect(hasDanglingDefinedTarget(strayStore, 10, fallbackTargetEditView)).toBe(true);
    });

    // #13363 code review round 8 finding 5: reuse legacyMissingRelationships and return early when source bytes are absent.
    it('#13363 code review round 8 finding 5 returns early without decoding candidates when source bytes are absent', async () => {
        const base = await parse(`${occurrenceModel}
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),(#999,'bad'));`, '#3,#4', 'IFC4X3');
        const legacyWithSource: IfcDataStore = { ...base, selectionRelationshipIndex: undefined };
        expect(hasDanglingDefinedTarget(legacyWithSource, 10)).toBe(true);

        const partialView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
        };
        const getEntitySpy = vi.fn((id: number) => base.getEntity(id));
        const sourcelessLegacy: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: undefined,
            source: EMPTY_SOURCE_BYTES,
            getEntity: getEntitySpy,
        };
        for (const view of [undefined, new MutablePropertyView(null, 'm'), partialView]) {
            expect(hasDanglingDefinedTarget(sourcelessLegacy, 10, view)).toBe(false);
        }
        expect(getEntitySpy).not.toHaveBeenCalled();
    });

    // #13363 code review round 8 finding 6: latch incomplete source and reason together on the first report.
    it('#13363 code review round 8 finding 6 latches incomplete source and reason together on the first report', () => {
        for (const returnsFlat of [true, false]) {
            const undefinedFirstReasons: Array<string | undefined> = [];
            appendRelatedQuantitySets(
                [],
                new Set(),
                new Set(),
                [70],
                (_ids, _visit, incomplete) => {
                    incomplete?.({ setId: 70, name: 'Qto_A', globalId: 'qa' }, undefined);
                    incomplete?.({ setId: 70, name: 'Qto_A', globalId: 'qa' }, 'second reason');
                    return returnsFlat ? [{ name: 'Qto_A', globalId: 'qa' }] : [];
                },
                () => {},
                undefined,
                reason => undefinedFirstReasons.push(reason),
            );
            expect(undefinedFirstReasons).toEqual([undefined]);

            const stringFirstReasons: Array<string | undefined> = [];
            appendRelatedQuantitySets(
                [],
                new Set(),
                new Set(),
                [71],
                (_ids, _visit, incomplete) => {
                    incomplete?.({ setId: 71, name: 'Qto_B', globalId: 'qb' }, 'first reason');
                    incomplete?.({ setId: 71, name: 'Qto_B', globalId: 'qb' }, 'second reason');
                    return returnsFlat ? [{ name: 'Qto_B', globalId: 'qb' }] : [];
                },
                () => {},
                undefined,
                reason => stringFirstReasons.push(reason),
            );
            expect(stringFirstReasons).toEqual(['first reason']);
        }
    });

    // #13363 review round 4 finding 2 (4904788909) & code review 3: non-numeric member tokens in quantity lists keep valid siblings and report incomplete on source and view.
    it.each(['occurrence', 'type'])('#13363 reports null members in a source %s quantity list while keeping valid siblings', async owner => {
        const body = owner === 'type' ? model : occurrenceModel;
        const topStore = await parse(body.replace('#33,#60', '#33,$,#60'));
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const topLevel = extractMaterialVolumes(topStore, 10, view);
            expect(topLevel).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(topLevel.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const nestedStore = await parse(body.replace('(#62)', '(#62,$)'));
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const nested = extractMaterialVolumes(nestedStore, 10, view);
            expect(nested).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(nested.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }

        if (owner === 'type') {
            const duplicateStore = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,$));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const rejectedDuplicate = extractMaterialVolumes(duplicateStore, 10, view);
                expect(rejectedDuplicate).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
                expect(rejectedDuplicate.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            }
        }
    });

    // #13363 code review 4: invalid HasPropertySets entries or non-list non-null values report incomplete on source and view.
    it('#13363 reports malformed type HasPropertySets on source and view', async () => {
        const psetWithNull = await parse(`${model.replace('(#32)', '(#35,$)')}
#35=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());
#36=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#32);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(psetWithNull, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }

        const qsetWithNull = await parse(model.replace('(#32)', '(#32,$)'));
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(qsetWithNull, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
        expect(readCurrentTypeQuantities(qsetWithNull, 10, new MutablePropertyView(null, 'm')).status).toBe('unavailable');

        for (const invalidSlot of ["'bad'", '#32']) {
            const nonList = await parse(model.replace('(#32)', invalidSlot));
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(nonList, 10, view)).toMatchObject({
                    elementVolume: null, volumeSource: null, complete: false,
                });
            }
        }

        for (const emptySlot of ['$', '()']) {
            const validEmpty = await parse(`${model.replace('(#32)', emptySlot)}
#36=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#32);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(validEmpty, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            }
        }
    });

    // #13363 review 4904788914: null HasQuantities on a complex group refuses width coverage without failing intact non-Width groups.
    it.each(['occurrence', 'type'])('#13363 refuses null HasQuantities on a %s complex group while keeping normal fallback', async owner => {
        const body = owner === 'type' ? model : occurrenceModel;
        const nullStore = await parse(body.replace('(#62)', '$'));
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(nullStore, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }

        const liveStore = await parse(body);
        const liveView = new MutablePropertyView(null, 'm');
        liveView.setPositionalAttribute(60, 2, null);
        const liveResult = extractMaterialVolumes(liveStore, 10, liveView);
        expect(liveResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
        expect(liveResult.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);

        if (owner === 'occurrence') {
            const noWidthStore = await parse(`${occurrenceModel.replace('(#62)', '(#64)').replace('(#63)', '(#64)')}
#64=IFCQUANTITYCOUNT('Count',$,$,1.,$);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const intact = extractMaterialVolumes(noWidthStore, 10, view);
                expect(intact).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
                expect(intact.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            }

            const withTypeFallback = await parse(`${occurrenceModel.replace('(#62)', '(#64)').replace('(#63)', '(#64)').replace("'Type',$,$,$,", "'Type',$,$,(#70),")}
#64=IFCQUANTITYCOUNT('Count',$,$,1.,$);
#70=IFCELEMENTQUANTITY('tq',$,'TypeWidths',$,$,(#71,#72));
#71=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#73),'Layer',$,$);
#72=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#74),'Layer',$,$);
#73=IFCQUANTITYLENGTH('Width',$,$,125.,$);
#74=IFCQUANTITYLENGTH('Width',$,#5,0.375,$);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const fallback = extractMaterialVolumes(withTypeFallback, 10, view);
                expect(fallback).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
                expect(fallback.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            }
        } else {
            const rejectedDuplicate = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#38));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);
#38=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,$,'Layer',$,$);`);
            for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
                const result = extractMaterialVolumes(rejectedDuplicate, 10, view);
                expect(result).toMatchObject({ elementVolume: 8, complete: true });
                expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            }
        }
    });

    it('V1 retains valid occurrence sets beside empty or malformed members', async () => {
        const store = await parse(`${occurrenceModel}
#70=IFCELEMENTQUANTITY('d',$,'Other',$,$,(#33));
#71=IFCRELDEFINESBYPROPERTIES('d',$,$,$,(#10),#70);`);
        for (const refs of [[], null, ['#33x']]) {
            const view = new MutablePropertyView(null, 'm');
            view.setPositionalAttribute(70, 5, refs);
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, complete: refs?.length === 0 });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    it('W1 skips deleted occurrence members before validation and budgeting', async () => {
        const store = await parse(`${occurrenceModel}
#70=IFCELEMENTQUANTITY('d',$,'Junk',$,$,(#33));
#71=IFCRELDEFINESBYPROPERTIES('d',$,$,$,(#10),#70);`);
        for (const refs of [['#33x'], Array(4097).fill('#33')]) {
            const view = viewWithQuantities(store);
            view.setPositionalAttribute(70, 5, refs);
            view.deleteQuantitySet(10, 'Junk');
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
        }
    });

    it('W2 honors set deletions with only a mutation journal', async () => {
        const store = await parse(occurrenceModel);
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Qto_WallBaseQuantities');
        Object.defineProperty(view, 'getQuantitiesForEntity', { value: undefined });
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeNull();
    });

    const valueless = (body: string) => parse(body.replace('#33,#60,#61', '#33').replace('#4,8.', '#4,$'));

    it('#13363 Z1 clears a refused occurrence unit only on explicit removal', async () => {
        const store = await parse(occurrenceModel.replace('#4,8.', '#3,8.'));
        const view = viewWithQuantities(store);
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeNull();
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume, null);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(9);
    });

    it('#13363 Z2 refuses duplicate Width children even when an earlier Width lacks a measurement', async () => {
        const store = await parse(occurrenceModel.replace('(#62)', '(#64,#62)') +
            "\n#64=IFCQUANTITYLENGTH('Width',$,$,$,$);");
        expect(extractAllMaterialsOnDemand(store, 10)[0].constituents?.map(c => c.thickness)).toEqual([undefined, 0.375]);
        for (const view of [undefined, viewWithQuantities(store)]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    it('#13363 Z3 reads a changed missing value without a mutation lookup', async () => {
        const store = await valueless(occurrenceModel);
        const view = viewWithQuantities(store);
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume);
        Object.defineProperty(view, 'getQuantityMutation', { value: undefined });
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(9);
    });

    it('#13363 Z4 budgets deleted unit candidates independently', async () => {
        const refs = Array.from({ length: 4199 }, (_, i) => '#' + (100 + i));
        const store = await parse(`${layers}
${refs.map(ref => `${ref}=IFCQUANTITYLENGTH('L${ref}',$,$,1.,$);`).join('\n')}
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#23=IFCQUANTITYLENGTH('Width',$,#3,10.,$);
#24=IFCELEMENTQUANTITY('old',$,'Dimensions',$,$,(${refs.slice(0, 3000)}));
#25=IFCELEMENTQUANTITY('usable',$,'Dimensions',$,$,(${refs.slice(3000)},#23));
#26=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#24);
#27=IFCRELDEFINESBYPROPERTIES('r3',$,$,$,(#10),#25);
${quantities('#22')}`);
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Dimensions');
        view.createQuantitySet(10, 'Dimensions', [
            { name: 'Width', value: 20, quantityType: QuantityType.Length, unit: 'mm' },
        ]);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
    });

    it('#13363 bounds all deleted unit candidates together', async () => {
        for (const [candidates, complete] of [[3, true], [5, false]] as const) {
            const big = Array.from({ length: candidates }, (_, i) => `#${40 + i}=IFCELEMENTQUANTITY('old${i}',$,'Dimensions',$,$,(${Array(4000).fill('#24').join(',')}));
#${60 + i}=IFCRELDEFINESBYPROPERTIES('o${i}',$,$,$,(#10),#${40 + i});`).join('\n');
            const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#23=IFCQUANTITYLENGTH('Width',$,#3,10.,$);
#24=IFCQUANTITYLENGTH('Length',$,$,1.,$);
${big}
#25=IFCELEMENTQUANTITY('usable',$,'Dimensions',$,$,(#23));
#27=IFCRELDEFINESBYPROPERTIES('r3',$,$,$,(#10),#25);
${quantities('#22')}`);
            const view = viewWithQuantities(store);
            view.deleteQuantitySet(10, 'Dimensions');
            view.createQuantitySet(10, 'Dimensions', [
                { name: 'Width', value: 20, quantityType: QuantityType.Length, unit: 'mm' },
            ]);
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete });
        }
    });

    it('#13363 X1 keeps a valueless occurrence NetVolume editable without measuring it as zero', async () => {
        const store = await valueless(occurrenceModel);
        expect(store.getQuantities(10)).toMatchObject([{ globalId: 'qt', quantities: [{ name: 'NetVolume', value: 0 }] }]);
        const view = viewWithQuantities(store, [31]);
        expect(extractMaterialVolumes(store, 10).elementVolume).toBeNull();
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 200, QuantityType.Length);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeNull();
        view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 0, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(0);
    });

    // #13363 review 4905356611: fallback valueless placeholder check compares projected type and unit as well as value.
    it('#13363 review 4905356611 checks projected type and unit before keeping valueless placeholder unchanged', async () => {
        const makeStore = (unit: string) => parse(`${occurrenceModel}
#70=IFCQUANTITYVOLUME('GrossVolume',$,#4,9.,$);`.replace('(#33,#60,#61)', '(#33,#70,#60,#61)').replace("#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);", `#33=IFCQUANTITYVOLUME('NetVolume',$,${unit},$,$);`));

        const withProjection = (
            netOverride: Partial<{ type: QuantityType; value: number; unit: string | undefined }>,
        ) => {
            const view = new MutablePropertyView(null, 'm');
            Object.defineProperty(view, 'getQuantityMutation', { value: undefined });
            const read = view.getQuantitiesForEntity.bind(view);
            Object.defineProperty(view, 'getQuantitiesForEntity', {
                value: (id: number, baseProvider?: Parameters<typeof read>[1], includeEmpty?: boolean) =>
                    read(id, baseProvider, includeEmpty).map(set => ({
                        ...set,
                        quantities: set.quantities.map(q => q.name === 'NetVolume' ? { ...q, ...netOverride } : q),
                    })),
            });
            return view;
        };

        const unitlessStore = await makeStore('$');
        expect(extractMaterialVolumes(unitlessStore, 10, withProjection({ type: QuantityType.Area, value: 0, unit: undefined }))).toMatchObject({
            elementVolume: 9, volumeSource: 'GrossVolume', complete: false,
        });
        expect(extractMaterialVolumes(unitlessStore, 10, withProjection({ type: QuantityType.Volume, value: 0, unit: 'm³' }))).toMatchObject({
            elementVolume: 9, volumeSource: 'GrossVolume', complete: false,
        });
        expect(extractMaterialVolumes(unitlessStore, 10, withProjection({ type: QuantityType.Volume, value: 0, unit: undefined }))).toMatchObject({
            elementVolume: 9, volumeSource: 'GrossVolume', complete: true,
        });

        const explicitStore = await makeStore('#6');
        expect(extractMaterialVolumes(explicitStore, 10, withProjection({ type: QuantityType.Volume, value: 0, unit: 'm³' }))).toMatchObject({
            elementVolume: 9, volumeSource: 'GrossVolume', complete: false,
        });
        expect(extractMaterialVolumes(explicitStore, 10, withProjection({ type: QuantityType.Volume, value: 0, unit: undefined }))).toMatchObject({
            elementVolume: 0, volumeSource: 'NetVolume', complete: true,
        });
        expect(extractMaterialVolumes(explicitStore, 10, withProjection({ type: QuantityType.Volume, value: 0, unit: 'mm³' }))).toMatchObject({
            elementVolume: 9, volumeSource: 'GrossVolume', complete: true,
        });
    });

    it('#13363 X1 keeps a valueless type NetVolume editable without measuring it as zero and still refuses invalid values', async () => {
        const store = await valueless(model);
        expect(extractTypeEntityOwnQuantities(store, 31)).toMatchObject([{ globalId: 'qt', quantities: [{ name: 'NetVolume', value: 0 }] }]);
        const view = viewWithQuantities(store, [31]);
        expect(extractMaterialVolumes(store, 10).elementVolume).toBeNull();
        view.setQuantity(31, 'Qto_WallBaseQuantities', 'Height', 200, QuantityType.Length);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeNull();
        expect(readCurrentTypeQuantities(store, 10, view).status).toBe('available');
        view.setQuantity(31, 'Qto_WallBaseQuantities', 'NetVolume', 0, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(0);

        const invalidStore = await parse(model.replace('#33,#60,#61', '#33').replace('#4,8.', "#4,'bad'"));
        const invalidView = viewWithQuantities(invalidStore, [31]);
        expect(readCurrentTypeQuantities(invalidStore, 10, invalidView).reason).toBe('Native type quantity value is unavailable');
    });

    it('#13363 X2 recovers units from one deleted instance only for explicit members', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#6,8.,$);
#23=IFCQUANTITYLENGTH('Width',$,#3,10.,$);
#24=IFCQUANTITYLENGTH('Length',$,#3,20.,$);
${quantities('#22,#23')}
#25=IFCELEMENTQUANTITY('other',$,'Qto_WallBaseQuantities',$,$,(#24));
#26=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#25);`);
        for (const unit of [undefined, 'mm']) {
            const view = viewWithQuantities(store);
            view.deleteQuantitySet(10, 'Qto_WallBaseQuantities');
            view.createQuantitySet(10, 'Qto_WallBaseQuantities', [
                { name: 'NetVolume', value: 12, quantityType: QuantityType.Volume },
                { name: 'Width', value: 10, quantityType: QuantityType.Length, unit: 'mm' },
                { name: 'Length', value: 20, quantityType: QuantityType.Length, unit },
            ]);
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 12, complete: !unit });
        }
    });

    it('#13363 X4 clears a refused type unit only on explicit removal', async () => {
        const store = await parse(model.replace('#4,8.', '#3,8.'));
        const view = viewWithQuantities(store, [31]);
        view.setQuantity(31, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeNull();
        view.setQuantity(31, 'Qto_WallBaseQuantities', 'NetVolume', 9, QuantityType.Volume, null);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(9);
    });

    it.each([0, 4097, 16385])('#13363 X5 isolates rejected candidates with %i valid references', async count => {
        const refs = count ? Array(count).fill('#23').join(',') : '$';
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#23=IFCQUANTITYLENGTH('Width',$,#3,10.,$);
#24=IFCELEMENTQUANTITY('old',$,'Dimensions',$,$,(${refs}));
#25=IFCELEMENTQUANTITY('usable',$,'Dimensions',$,$,(#23));
#26=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#24);
#27=IFCRELDEFINESBYPROPERTIES('r3',$,$,$,(#10),#25);
${quantities('#22')}`);
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Dimensions');
        view.createQuantitySet(10, 'Dimensions', [
            { name: 'Width', value: 20, quantityType: QuantityType.Length, unit: 'mm' },
        ]);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
    });

    it('W3 recovers explicit units when recreation drops the native GlobalId', async () => {
        const store = await parse(occurrenceModel.replace('#4,8.', '#6,8000000000.'));
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Qto_WallBaseQuantities');
        view.createQuantitySet(10, 'Qto_WallBaseQuantities', [
            { name: 'NetVolume', value: 12000000000, quantityType: QuantityType.Volume, unit: 'mm³' },
        ]);
        const result = extractMaterialVolumes(store, 10, view);
        expect(result.elementVolume).toBeCloseTo(12);
        expect(result.complete).toBe(true);
        expect(result.associations[0].shares.map(s => s.fraction)).toEqual([0.5, 0.5]);
    });

    it('V3 preserves native units after journal recreation without a deletion query', async () => {
        const store = await parse(occurrenceModel.replace('#4,8.', '#6,8000000000.')
            .replace("IFCELEMENTQUANTITY('qt'", 'IFCELEMENTQUANTITY($'));
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Qto_WallBaseQuantities');
        view.createQuantitySet(10, 'Qto_WallBaseQuantities', [
            { name: 'NetVolume', value: 12e9, quantityType: QuantityType.Volume, unit: 'mm³' },
        ]);
        Object.defineProperty(view, 'isQuantitySetDeleted', { value: undefined });
        const result = extractMaterialVolumes(store, 10, view);
        expect(result).toMatchObject({ elementVolume: 12, complete: true });
        expect(result.associations[0].shares.map(s => s.volume)).toEqual([6, 6]);
    });

    it('V4 preserves source set precedence without the occurrence map', async () => {
        const store = await parse(`${layers}
#20=IFCELEMENTQUANTITY('a',$,'First',$,$,(#22));
#21=IFCELEMENTQUANTITY('b',$,'Second',$,$,(#23));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,#4,12.,$);
#24=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#10),#21);
#25=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#10),#20);`);
        // #21 is linked first in the file, so it comes first with the map and without it (#14624).
        expect(store.onDemandQuantityMap?.get(10)).toEqual([21, 20]);
        expect(extractMaterialVolumes(store, 10).elementVolume).toBe(12);
        const restored = { ...store, onDemandQuantityMap: undefined };
        expect(extractMaterialVolumes(restored, 10).elementVolume).toBe(12);
    });

    it('W5 resolves deferred occurrence sets without an on-demand map', async () => {
        const store = await parse(occurrenceModel);
        const byId = new Map(store.entityIndex.byId);
        const definition = byId.get(32);
        if (!definition) throw new Error('Missing occurrence fixture set');
        byId.delete(32);
        const restored = {
            ...store, onDemandQuantityMap: undefined,
            entityIndex: { ...store.entityIndex, byId },
            deferredEntityIndex: new Map([[32, definition]]),
        };
        expect(extractMaterialVolumes(restored, 10)).toMatchObject({ elementVolume: 8, complete: true });
    });

    it('V5 keeps material assignments on minimal stores without a graph or quantity map', async () => {
        const store = await parse(layers);
        const minimal = { ...store, onDemandQuantityMap: undefined };
        Reflect.deleteProperty(minimal, 'relationships');
        const result = extractMaterialVolumes(minimal, 10);
        expect(result.elementVolume).toBeNull();
        expect(result.associations.map(row => row.definitionId)).toEqual([35]);
    });

    it('W4 pairs repeated set identities and quantity names in source order', async () => {
        const store = await parse(`${layers}
#20=IFCELEMENTQUANTITY($,$,'Base',$,$,(#22));
#21=IFCELEMENTQUANTITY($,$,'Base',$,$,(#23));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,12.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
#24=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#10),#20);
#25=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#10),#21);`);
        const view = viewWithQuantities(store);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 12, complete: true });
        view.setPositionalAttribute(22, 3, null);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
    });

    // #13363 review round 4 finding 1 (4904767737): duplicate member names inside one set match by identity/order, not first-name lookup.
    it('#13363 matches duplicate NetVolume members in one set without shadowing a measured second member', async () => {
        for (const [firstUnit, firstValue, secondUnit, secondValue, expectedVolume] of [
            ['#4', '$', '#4', '8.', 8],
            ['#6', '$', '#4', '8.', 8],
            ['$', '$', '$', '8.', 8],
            ['#6', '9000000000.', '#4', '8.', 9],
        ] as const) {
            const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,${firstUnit},${firstValue},$);
#23=IFCQUANTITYVOLUME('NetVolume',$,${secondUnit},${secondValue},$);
#24=IFCQUANTITYLENGTH('Width',$,$,10.,$);
${quantities('#24,#22,#23')}`);
            const expected = { elementVolume: expectedVolume, volumeSource: 'NetVolume' as const, complete: true };
            expect(extractMaterialVolumes(store, 10)).toMatchObject(expected);
            expect(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject(expected);

            const edited = viewWithQuantities(store);
            edited.deleteQuantity(10, 'Qto_WallBaseQuantities', 'Width');
            expect(extractMaterialVolumes(store, 10, edited)).toMatchObject(expected);

            const clonedView = new MutablePropertyView(null, 'm');
            const readQuantities = clonedView.getQuantitiesForEntity.bind(clonedView);
            Object.defineProperty(clonedView, 'getQuantitiesForEntity', {
                value: (id: number, baseProvider?: Parameters<typeof readQuantities>[1], includeEmpty?: boolean) =>
                    readQuantities(id, baseProvider, includeEmpty).map(set => ({
                        ...set, quantities: set.quantities.map(q => ({ ...q })),
                    })),
            });
            expect(extractMaterialVolumes(store, 10, clonedView)).toMatchObject(expected);
        }
    });

    it('V7 finds the native unit in a later same-name set without GlobalIds', async () => {
        const store = await parse(`${layers}
#20=IFCELEMENTQUANTITY($,$,'Base',$,$,(#22));
#21=IFCELEMENTQUANTITY($,$,'Base',$,$,(#23));
#22=IFCQUANTITYCOUNT('Count',$,$,1.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
#24=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#10),#20);
#25=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#10),#21);`);
        const result = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(result.elementVolume).toBeCloseTo(8);
        expect(result.complete).toBe(true);
    });

    it('V7 keeps native units separate across distinct GlobalIds', async () => {
        const store = await parse(`${layers}
#20=IFCELEMENTQUANTITY('a',$,'Base',$,$,(#22));
#21=IFCELEMENTQUANTITY('b',$,'Base',$,$,(#23));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,12.,$);
#23=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
#24=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#10),#20);
#25=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#10),#21);`);
        const view = viewWithQuantities(store);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 12, complete: true });
        view.setPositionalAttribute(22, 3, null);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
    });

    it('CR1 ignores oversized children of a deleted occurrence set', async () => {
        const store = await parse(`${occurrenceModel}
#70=IFCELEMENTQUANTITY('d',$,'Deleted',$,$,(#71,#72));
#71=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(${Array(4097).fill('#62').join(',')}),'Part',$,$);
#72=IFCQUANTITYCOUNT('Count',$,$,1.,$);
#73=IFCRELDEFINESBYPROPERTIES('d',$,$,$,(#10),#70);`);
        const view = viewWithQuantities(store);
        view.deleteQuantitySet(10, 'Deleted');
        const result = extractMaterialVolumes(store, 10, view);
        expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        expect(result.complete).toBe(true);
    });

    it('CR2 keeps the owned complex-only identity ahead of a complex-only duplicate', async () => {
        const store = await parse(`${model.replace('(#33,#60,#61)', '(#60)')}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#61));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);
${quantities('#33')}`);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result.associations[0].shares.map(s => s.width)).toEqual([0.125, undefined]);
        }
    });

    it('CR3 only requires inherited widths for implicit fractions', async () => {
        const store = await parse(`${model.replace(',#4,8.', ',#999,8.').replace('#11,$,$);', '#11,0.25,$);')}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
${quantities('#22,#61')}`);
        const view = new MutablePropertyView(null, 'm');
        const result = extractMaterialVolumes(store, 10, view);
        expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        expect(result.complete).toBe(true);
        view.deleteEntity(61);
        expect(extractMaterialVolumes(store, 10, view).complete).toBe(false);
    });

    it('CR4 distinguishes absent width from measured zero', async () => {
        for (const width of ['$', '0.']) {
            const store = await parse(occurrenceModel.replace('125.', width));
            for (const view of [null, new MutablePropertyView(null, 'm')]) {
                expect(extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.volume))
                    .toEqual(width === '$' ? [4, 4] : [0, 8]);
            }
        }
    });

    it('CR5 ignores unreadable children in rejected type definitions', async () => {
        const store = await parse(`${model}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#38));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);
#38=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#999),'Part',$,$);`);
        for (const view of [new MutablePropertyView(null, 'm'), null]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            expect(result.complete).toBe(true);
        }
    });

    // #13363 PRRT_kwDOQ3UF-87DdMId
    it('reads edited occurrence quantity tokens and refuses partial references', async () => {
        const store = await parse(occurrenceModel);
        const view = new MutablePropertyView(null, 'm');
        view.setPositionalAttribute(32, 5, ['#33', 60, '#61']);
        const result = extractMaterialVolumes(store, 10, view);
        expect(result).toMatchObject({ elementVolume: 8, complete: true });
        expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        view.setPositionalAttribute(32, 5, ['#33x']);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, complete: false });
    });

    it('Fqn visits each transported occurrence set once', async () => {
        const store = await parse(`${occurrenceModel.replace('(#33,#60,#61)', '(#33,#60)')}
#36=IFCELEMENTQUANTITY('q2',$,'Other',$,$,(#61));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#10),#36);`);
        store.onDemandQuantityMap?.set(10, [32, 32, 36]);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    it('FrH reports unreadable source children while retaining flat volume', async () => {
        for (const body of [occurrenceModel, model]) {
            const result = extractMaterialVolumes(await parse(body.replace('(#62)', '(#999)')), 10);
            expect(result).toMatchObject({ complete: false, elementVolume: 8 });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    it('#13363 preserves the usage remainder after 0.7, 0.2 and 0.1', async () => {
        const store = await parse(constituents('0.7', '0.2', '0.1', '$')
            .replace("#43=IFCMATERIALCONSTITUENT('Liner',$,#11", "#43=IFCMATERIALCONSTITUENT('Liner',$,#12"));
        const total = 0.7 + 0.2 + 0.1;
        expect(collectMaterialLeaves(store, 50).map(m => m.weight)).toEqual([total, 1 - total]);
    });

    it('Frr preserves tiny positive usage remainders', async () => {
        const store = await parse(constituents('0.9999999995', '$').replace("#41=IFCMATERIALCONSTITUENT('Core',$,#11", "#41=IFCMATERIALCONSTITUENT('Core',$,#12"));
        expect(collectMaterialLeaves(store, 50).map(m => m.weight)).toEqual([0.9999999995, 1 - 0.9999999995]);
    });

    it('Fr4 recovers explicit units when the occurrence map is absent', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,#6,8000000000.,$);
${quantities('#22')}`);
        const table = new QuantityTableBuilder(store.strings);
        table.add({ entityId: 10, qsetName: 'Base', quantityName: 'NetVolume', quantityType: QuantityType.Volume, value: 8e9 });
        const restored = { ...store, onDemandQuantityMap: undefined, quantities: table.build() };
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(restored, 10, view).elementVolume).toBeCloseTo(8);
        }
    });

    const spatial = `${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8000000000.,$);
${quantities('#22')}
#80=IFCUNITASSIGNMENT((#5,#6));
#82=IFCRELAGGREGATES('a',$,$,$,#1,(#10));`;

    it('CR7 resolves a newly created project alongside the saved project', async () => {
        const store = await parse(spatial);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const project = view.createEntity('IFCPROJECT', ['p2', null, 'Other', null, null, null, null, null, 80]);
        view.setPositionalAttribute(82, 4, project.expressId);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeCloseTo(8);
    });

    it('reads a later project without a length unit in the units of the file, not in metres (#14634)', async () => {
        for (const assignment of ['$', '#80']) {
            const store = await parse(`${spatial.replace('#80=IFCUNITASSIGNMENT((#5,#6));', '#80=IFCUNITASSIGNMENT((#79));').replace('$,#1,(#10)', '$,#81,(#10)')}
#79=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,${assignment});`, '#3,#6');
            expect(extractMaterialVolumes(store, 10)).toMatchObject({ complete: true });
            expect(extractMaterialVolumes(store, 10).elementVolume, assignment).toBeCloseTo(8);
        }
    });

    it('does not read a later project without a length unit in metres once the first project is deleted (#14634)', async () => {
        for (const assignment of ['$', '#78', '#80']) {
            const store = await parse(`${spatial.replace('$,#1,(#10)', '$,#81,(#10)')}
#78=IFCUNITASSIGNMENT((#79));
#79=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,${assignment});`, '#3,#6');
            const view = new MutablePropertyView(null, 'm');
            view.deleteEntity(1);
            const { elementVolume, complete } = extractMaterialVolumes(store, 10, view);
            // #80 has units of its own, cubic millimetres among them, and keeps them.
            if (assignment === '#80') expect(elementVolume).toBeCloseTo(8);
            else expect({ elementVolume, complete }, assignment).toEqual({ elementVolume: null, complete: false });
        }
    });

    // #13363 PRRT_kwDOQ3UF-87DdMIh
    it('refuses default units when a second project leaves ownership unresolved', async () => {
        const store = await parse(spatial);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        view.createEntity('IFCPROJECT', ['p2', null, 'Other', null, null, null, null, null, 80]);
        view.deleteEntity(82);
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: null, complete: false });
    });

    it('#13363 refuses an alias placed in a storey with no path to either project', async () => {
        const store = await parse(`${spatial}
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,#80);
#83=IFCBUILDINGSTOREY('s',$,'Storey',$,$,$,$,$,.ELEMENT.,$);`);
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', ['c', null, null, null, [alias], 83]);
        expect(extractMaterialVolumes(store, alias, view)).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(8e9);
    });

    it('Fp8 prefers alias ownership and inherits the base project when unplaced', async () => {
        const store = await parse(spatial + "\n#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,#80);");
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(1000);
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBe(8e9);
        view.createEntity('IFCRELAGGREGATES', ['a2', null, null, null, 81, [alias]]);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBeCloseTo(8);
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(8e9);
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3v4
    it('refuses missing native children but allows tombstones and keeps NetVolume', async () => {
        const occurrence = model.replace('(#32)', '$') + "\n#35=IFCRELDEFINESBYPROPERTIES('q',$,$,$,(#10),#32);";
        for (const body of [occurrence, model]) {
            const store = await parse(body);
            const view = new MutablePropertyView(null, 'm');
            view.deleteEntity(62);
            expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
            const broken = await parse(body.replace('(#62)', '(#999)'));
            const result = extractMaterialVolumes(broken, 10, new MutablePropertyView(null, 'm'));
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3va
    it('refuses tracked deletion of a relationship-only type set even without flat rows', async () => {
        for (const refs of ['(#33)', '(#60,#61)']) {
            const store = await parse(`${model.replace('(#33,#60,#61)', refs)}
#35=IFCRELDEFINESBYPROPERTIES('q',$,$,$,(#31),#32);`);
            const view = new MutablePropertyView(null, 'm');
            view.setQuantityExtractor(id => extractTypeEntityOwnQuantities(store, id, view));
            view.deleteQuantitySet(31, 'Qto_WallBaseQuantities');
            expect(view.isQuantitySetDeleted(31, 'Qto_WallBaseQuantities')).toBe(true);
            // The journal still tracks the deletion after the type drops its direct link.
            view.setPositionalAttribute(31, 5, null);
            expect(extractMaterialVolumes(store, 10, view).complete, refs).toBe(false);
            if (refs === '(#33)') expect(readCurrentTypeQuantities(store, 10, view).reason).toMatch(/Relationship-attached/);
        }
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3vr and PRRT_kwDOQ3UF-87Dc7co
    it('takes the accepted mixed related set over a complex-only duplicate', async () => {
        const store = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#61)')}
#35=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#31),#32);
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60,#61));
#37=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#31),#36);`);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, view);
            expect(result.elementVolume).toBe(8);
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    it('#13363 decodes a repeated related complex group once across the flat fallback', async () => {
        const children = Array(4_096).fill('#62').join(',');
        const groups = Array(256).fill('#60').join(',');
        const store = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', `(#33,${groups})`)
            .replace('(#62)', `(${children})`)}
#35=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#31),#32);`);
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            const result = extractMaterialVolumes(store, 10);
            expect(result).toMatchObject({ elementVolume: 8, complete: false });
            expect(result.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 60)).toHaveLength(1);
        } finally {
            decode.mockRestore();
        }
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3vv
    it('visits one related width once across repeated relationship ids', async () => {
        const store = await parse(`${model.replace('(#32)', '$').replace('(#33,#60,#61)', '(#33,#60)')}
#35=IFCRELDEFINESBYPROPERTIES('a',$,$,$,(#31),#32);
#36=IFCRELDEFINESBYPROPERTIES('b',$,$,$,(#31),#32);
#37=IFCELEMENTQUANTITY('qt2',$,'Other',$,$,(#61,#38));
#38=IFCQUANTITYCOUNT('Count',$,$,1.,$);
#39=IFCRELDEFINESBYPROPERTIES('c',$,$,$,(#31),#37);`);
        // The columnar index deduplicates today, but transported maps can list an id per relationship.
        store.onDemandQuantityMap?.set(31, [32, 32, 37]);
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(store, 10).associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
            expect(decode.mock.calls.filter(([ref]) => ref.expressId === 32)).toHaveLength(1);
        } finally {
            decode.mockRestore();
        }
        const current = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(current.associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
    });

    // #13363 PRRT_kwDOQ3UF-87Dc3vn
    it('converts volumes and widths against the project after a spatial move', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8000000000.,$);
${quantities('#22')}
#80=IFCUNITASSIGNMENT((#5,#6));
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,#80);
#82=IFCBUILDINGSTOREY('s1',$,'First',$,$,$,$,$,.ELEMENT.,$);
#83=IFCBUILDINGSTOREY('s2',$,'Second',$,$,$,$,$,.ELEMENT.,$);
#84=IFCRELAGGREGATES('a1',$,$,$,#1,(#82));
#85=IFCRELAGGREGATES('a2',$,$,$,#81,(#83));
#86=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#10),#82);`);
        const view = new MutablePropertyView(null, 'm');
        const read = () => extractMaterialVolumes(store, 10, view);
        expect(read().elementVolume).toBe(8e9);
        view.setPositionalAttribute(86, 5, '#83');
        expect(read().elementVolume).toBeCloseTo(8);
        expect(read().associations[0].shares[0].width).toBe(50);
        view.setPositionalAttribute(85, 4, '#1');
        expect(read().elementVolume).toBe(8e9);
        view.deleteEntity(85);
        view.createEntity('IFCRELAGGREGATES', ['a3', null, null, null, 81, [83]]);
        expect(read().elementVolume).toBeCloseTo(8);
        expect(read().complete).toBe(true);
        expect(extractMaterialVolumes(store, 10).elementVolume).toBe(8e9);
    });

    // #13363 code review: an edited IfcRelNests hop counts, as the parser files it under Aggregates.
    it('follows an edited nesting hop to the owning project', async () => {
        const store = await parse(`${layers}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,8000000000.,$);
${quantities('#22')}
#80=IFCUNITASSIGNMENT((#5,#6));
#81=IFCPROJECT('p2',$,'Other',$,$,$,$,$,#80);
#82=IFCBUILDINGSTOREY('s1',$,'First',$,$,$,$,$,.ELEMENT.,$);
#83=IFCBUILDINGSTOREY('s2',$,'Second',$,$,$,$,$,.ELEMENT.,$);
#84=IFCRELAGGREGATES('a1',$,$,$,#1,(#82));
#85=IFCRELAGGREGATES('a2',$,$,$,#81,(#83));
#86=IFCRELNESTS('n',$,$,$,#82,(#10));`);
        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBe(8e9);
        view.setPositionalAttribute(86, 4, '#83');
        expect(extractMaterialVolumes(store, 10, view).elementVolume).toBeCloseTo(8);
    });

    it('reads a refused native type once across occurrences and retries after a revision', async () => {
        const store = await parse(model.replace(',#4,8.', ',#999,8.'));
        const view = new MutablePropertyView(null, 'm');
        const reads = vi.spyOn(view, 'getMutationsForEntity');
        try {
            for (const id of ids) {
                expect(extractMaterialVolumes(store, id, view)).toMatchObject({ elementVolume: null, complete: false });
            }
            expect(readCurrentTypeQuantities(store, 10, view).status).toBe('unavailable');
            // One read per mode (visiting, its retry without complex members, plain), not one per occurrence.
            expect(reads.mock.calls.filter(([id]) => id === 31)).toHaveLength(3);
            view.setPositionalAttribute(33, 2, 4);
            expect(extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.volume)).toEqual([2, 6]);
        } finally {
            reads.mockRestore();
        }
    });

    // #7353 viewer contract (hosted witness on #13363): the plain read refuses complex members.
    it('keeps the plain type read refusing complex members while volumes read through them', async () => {
        const store = await parse(model);
        const view = new MutablePropertyView(null, 'm');
        expect(readCurrentTypeQuantities(store, 10, view)).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('unsupported') });
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: true });
        expect(readCurrentTypeQuantities(store, 10, view).status).toBe('unavailable');
    });

    it('can collect widths after an earlier occurrence needed only the type volume', async () => {
        const store = await parse(`${model.replace('(#10,#13,#14,#15,#16),#50', '(#13,#14,#15,#16),#50')}
#52=IFCRELASSOCIATESMATERIAL('single',$,$,$,(#10),#11);`);
        for (const view of [null, new MutablePropertyView(null, 'm')]) {
            const volumes = (id: number) => extractMaterialVolumes(store, id, view).associations[0].shares.map(s => s.volume);
            expect(volumes(10)).toEqual([8]);
            expect(volumes(13)).toEqual([2, 6]);
            expect(volumes(10)).toEqual([8]);
            expect(volumes(14)).toEqual([2, 6]);
        }
    });

    it('reports a refused type read even when the occurrence has its own volume', async () => {
        const store = await parse(`${model.replace(',#4,8.', ',#999,8.')}
#22=IFCQUANTITYVOLUME('NetVolume',$,$,4.,$);
${quantities('#22')}`);
        const result = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
        expect(result).toMatchObject({ elementVolume: 4, complete: false });
        expect(extractMaterialVolumes(store, 10)).toEqual(result);
    });

    // #13363 review 4905226720: source IfcRelDefinesByType pointing to a missing or non-type target must refuse type coverage.
    it('#13363 review 4905226720 reports missing or non-type DefinesByType targets on source and view', async () => {
        const partialView: MetadataReadView = {
            isDeleted: () => false,
            getNewEntities: () => [],
            getNewEntity: () => null,
            getPositionalMutationsForEntity: () => null,
            getAttributeMutationsForEntity: () => [],
            getMutationRevision: () => 0,
        };

        const missingType = await parse(`${constituents('$', '$')}
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
${quantities('#22')}
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#999);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm'), partialView]) {
            const result = extractMaterialVolumes(missingType, 10, view);
            expect(result).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: false });
            expect(result.associations[0].shares.map(s => [s.fractionSource, s.volume])).toEqual([['equal', 4], ['equal', 4]]);
            expect(readTypeQuantitiesForElement(missingType, 10, view)).toEqual({ quantities: null, refused: true });
        }
        expect(extractTypeQuantitiesOnDemand(missingType, 10)).toBeNull();
        // Without source bytes nothing was read, so nothing is refused.
        const sourceless: IfcDataStore = { ...missingType, source: EMPTY_SOURCE_BYTES };
        expect(readTypeQuantitiesForElement(sourceless, 10)).toEqual({ quantities: null, refused: false });
        expect(extractTypeEntityOwnQuantities(missingType, 999)).toEqual([]);

        const deletedRelView = new MutablePropertyView(null, 'm');
        deletedRelView.deleteEntity(34);
        const deletedRelResult = extractMaterialVolumes(missingType, 10, deletedRelView);
        expect(deletedRelResult).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        expect(deletedRelResult.associations[0].shares.map(s => s.volume)).toEqual([4, 4]);

        const createdTypeView = new MutablePropertyView(null, 'm');
        createdTypeView.setExpressIdWatermark(998);
        createdTypeView.createEntity('IFCWALLTYPE', ['t', null, 'Type', null, null, null, null, null, null, '.STANDARD.']);
        expect(extractMaterialVolumes(missingType, 10, createdTypeView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: true,
        });

        const nonType = await parse(`${constituents('$', '$')}
#13=IFCWALL('w2',$,'Other',$,$,$,$,$,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
${quantities('#22')}
#34=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#13);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm'), partialView]) {
            expect(extractMaterialVolumes(nonType, 10, view)).toMatchObject({
                elementVolume: 8, volumeSource: 'NetVolume', complete: false,
            });
            expect(readTypeQuantitiesForElement(nonType, 10, view)).toEqual({ quantities: null, refused: true });
        }

        const missingTypeNoVolume = await parse(`${layers}
#37=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#999);`);
        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            expect(extractMaterialVolumes(missingTypeNoVolume, 10, view)).toMatchObject({
                elementVolume: null, volumeSource: null, complete: false,
            });
        }

        const validTypeStore = await parse(occurrenceModel.replace('#33,#60,#61', '#33'));
        const deletedTypeView = new MutablePropertyView(null, 'm');
        deletedTypeView.deleteEntity(31);
        expect(extractMaterialVolumes(validTypeStore, 10, deletedTypeView)).toMatchObject({
            elementVolume: 8, volumeSource: 'NetVolume', complete: false,
        });
    });

    it('keeps a flat type read when only its complex children exceed the read limit', async () => {
        // 4,095 flat references fit the type limit; the two nested widths push it over.
        const filler = Array.from({ length: 4_092 }, (_, i) => `#${1000 + i}=IFCQUANTITYCOUNT('C${i}',$,$,1.,$);`).join('\n');
        const refs = Array.from({ length: 4_092 }, (_, i) => `#${1000 + i}`).join(',');
        const store = await parse(`${model.replace('(#33,#60,#61)', `(#33,#60,#61,${refs})`)}
${filler}`);
        const view = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(store, 10, view)).toMatchObject({ elementVolume: 8, complete: false });
        // The public flat read keeps the #7353 contract: a complex member is unsupported.
        expect(readCurrentTypeQuantities(store, 10, view)).toMatchObject({ status: 'unavailable' });
    });

    it('does not take widths from a deleted type set or a rejected duplicate', async () => {
        const store = await parse(model);
        const view = viewWithQuantities(store, [31]);
        expect(extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.width)).toEqual([0.125, 0.375]);
        view.deleteQuantitySet(31, 'Qto_WallBaseQuantities');
        expect(extractMaterialVolumes(store, 10, view).associations[0].shares.map(s => s.width)).toEqual([undefined, undefined]);
        // Same name and GlobalId through IfcRelDefinesByProperties: the flat merge
        // rejects the second set, so its widths must not count either.
        const duplicate = await parse(`${model.replace('(#33,#60,#61)', '(#33)')}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#60,#61));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
        for (const current of [null, new MutablePropertyView(null, 'm')]) {
            const { shares } = extractMaterialVolumes(duplicate, 10, current).associations[0];
            expect(shares.map(s => s.width)).toEqual([undefined, undefined]);
            expect(shares.map(s => s.volume)).toEqual([4, 4]);
        }
    });

    // #13363 review thread r4903672318: a flat-only related set owns its identity, so a
    // later duplicate that the flat merge rejects contributes no widths.
    it('does not take widths from a related duplicate behind a flat-only related set', async () => {
        const store = await parse(`${model.replace("$,(#32),$,$,$,.STANDARD.", "$,$,$,$,$,.STANDARD.").replace('(#33,#60,#61)', '(#33)')}
#38=IFCRELDEFINESBYPROPERTIES('ra',$,$,$,(#31),#32);
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#60,#61));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
        for (const current of [null, new MutablePropertyView(null, 'm')]) {
            const result = extractMaterialVolumes(store, 10, current);
            expect(result.elementVolume).toBe(8);
            expect(result.associations[0].shares.map(s => s.width)).toEqual([undefined, undefined]);
        }
    });

    // #13363 review thread PRRT_kwDOQ3UF-87Dc05d: a complex-only own set yields no flat set, so the
    // flat merge accepts a same-identity related set, and its widths count too.
    it('takes widths from a related set behind a complex-only own set of the same identity', async () => {
        const store = await parse(`${model.replace('(#33,#60,#61)', '(#60)')}
#36=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#61));
#37=IFCRELDEFINESBYPROPERTIES('rt',$,$,$,(#31),#36);`);
        for (const current of [null, new MutablePropertyView(null, 'm')]) {
            const { shares } = extractMaterialVolumes(store, 10, current).associations[0];
            expect(shares.map(s => s.width)).toEqual([0.125, 0.375]);
            expect(shares.map(s => s.volume)).toEqual([2, 6]);
        }
    });

    it('reads the type an edited alias carries before its saved base', async () => {
        const store = await parse(`${model}
#90=IFCWALLTYPE('t2',$,'Other',$,$,(#91),$,$,$,.STANDARD.);
#91=IFCELEMENTQUANTITY('qt2',$,'Qto_WallBaseQuantities',$,$,(#92));
#92=IFCQUANTITYVOLUME('NetVolume',$,#4,20.,$);`);
        const view = new MutablePropertyView(null, 'm');
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBe(8);
        view.createEntity('IFCRELDEFINESBYTYPE', ['r2', null, null, null, [alias], 90]);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBe(20);
    });

    // #13363 code review: an alias whose own type has no quantities does not borrow the base's type volume.
    it('does not fall back to the base type when the alias has a type without quantities', async () => {
        const store = await parse(`${model}
#93=IFCWALLTYPE('t3',$,'Empty',$,$,$,$,$,$,.STANDARD.);`);
        const view = new MutablePropertyView(null, 'm');
        const alias = view.createEntity('IFCWALL', ['w2', null, 'Wall', null, null, null, null, null, null]).expressId;
        view.setEntityAlias(alias, 10);
        view.createEntity('IFCRELDEFINESBYTYPE', ['r3', null, null, null, [alias], 93]);
        expect(extractMaterialVolumes(store, alias, view).elementVolume).toBeNull();
    });

    it('decodes a shared source quantity set once and applies each project scale during replay', async () => {
        const store = await parse(`${model}
#80=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#81=IFCUNITASSIGNMENT((#80,#4));
#82=IFCPROJECT('p2',$,'Other project',$,$,$,$,$,#81);
#83=IFCRELAGGREGATES('r1',$,$,$,#1,(#10));
#84=IFCRELAGGREGATES('r2',$,$,$,#82,(#13,#14,#15,#16));`);
        const decode = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            const first = extractMaterialVolumes(store, 10).associations[0].shares;
            expect(first.map(s => s.volume)).toEqual([2, 6]);
            for (const id of others) {
                const shares = extractMaterialVolumes(store, id).associations[0].shares;
                expect(shares.map(s => s.width)).toEqual([1.25, 0.375]);
                expect(shares[0].volume).toBeCloseTo(8 * 10 / 13);
            }
            for (const id of [31, 32, 33, 60, 61, 62, 63]) {
                expect(decode.mock.calls.filter(([ref]) => ref.expressId === id)).toHaveLength(1);
            }
        } finally {
            decode.mockRestore();
        }
    });

    it('keeps public source type quantity extractors working despite unrelated malformed typing rows (#13363)', async () => {
        const expectedQsets = [{
            name: 'Qto_WallBaseQuantities',
            globalId: 'qt',
            quantities: [{
                name: 'NetVolume',
                type: QuantityType.Volume,
                value: 8,
                explicitUnit: 'm³',
                explicitUnitSiScale: 1,
            }],
        }];
        const expectedTypeInfo = { typeName: 'Type', typeId: 30, quantities: expectedQsets };

        const relAttachedStore = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#36=IFCRELDEFINESBYPROPERTIES('rq',$,$,$,(#30),#32);
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#99),$);`);
        expect(relAttachedStore.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        expect(extractTypeQuantitiesOnDemand(relAttachedStore, 10)).toEqual(expectedTypeInfo);
        expect(extractTypeEntityOwnQuantities(relAttachedStore, 30)).toEqual(expectedQsets);
        const relMaterialVolumes = extractMaterialVolumes(relAttachedStore, 10);
        expect(relMaterialVolumes).toEqual(extractMaterialVolumes(relAttachedStore, 10, new MutablePropertyView(null, 'm')));
        expect(relMaterialVolumes).toMatchObject({ elementVolume: null, complete: false });

        const ownPropStore = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#99),$);`);
        expect(ownPropStore.selectionRelationshipIndex?.typeRefusals.has(75)).toBe(true);
        expect(extractTypeQuantitiesOnDemand(ownPropStore, 10)).toEqual(expectedTypeInfo);
        expect(extractTypeEntityOwnQuantities(ownPropStore, 30)).toEqual(expectedQsets);
        const ownMaterialVolumes = extractMaterialVolumes(ownPropStore, 10);
        expect(ownMaterialVolumes).toEqual(extractMaterialVolumes(ownPropStore, 10, new MutablePropertyView(null, 'm')));
        expect(ownMaterialVolumes).toMatchObject({ elementVolume: null, complete: false });
    });

    it('matches empty view on legacy stores with irregular definition targets and row limits (#13363)', async () => {
        const irregularBase = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),#11);`);
        const legacyIrregular: IfcDataStore = { ...irregularBase, selectionRelationshipIndex: undefined };
        expect(Array.from(legacyIrregular.relationships.forward.edgeRelIds)).toContain(75);
        const irregularEmpty = extractMaterialVolumes(legacyIrregular, 10, new MutablePropertyView(null, 'm'));
        expect(irregularEmpty).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(legacyIrregular, 10)).toEqual(irregularEmpty);
        expect(extractMaterialVolumes(irregularBase, 10)).toEqual(
            extractMaterialVolumes(irregularBase, 10, new MutablePropertyView(null, 'm')),
        );

        const irregularWithOccBase = await parse(`#20=IFCELEMENTQUANTITY('qi',$,'Qto_Indexed',$,$,(#21));
#21=IFCQUANTITYVOLUME('NetVolume',$,#4,5.,$);
#22=IFCRELDEFINESBYPROPERTIES('ri',$,$,$,(#10),#20);
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#75=IFCRELDEFINESBYPROPERTIES('g',$,$,$,(#30),#11);`);
        const corruptLegacyIrregular: IfcDataStore = {
            ...corruptEntity(irregularWithOccBase, 75),
            selectionRelationshipIndex: undefined,
        };
        expect(Array.from(corruptLegacyIrregular.relationships.forward.edgeRelIds)).toContain(75);
        const irregularOccEmpty = extractMaterialVolumes(corruptLegacyIrregular, 10, new MutablePropertyView(null, 'm'));
        expect(irregularOccEmpty).toMatchObject({ elementVolume: 5, complete: false });
        expect(extractMaterialVolumes(corruptLegacyIrregular, 10)).toEqual(irregularOccEmpty);

        const validBase = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);`);
        const byType = new Map(validBase.entityIndex.byType);
        byType.set('IFCRELDEFINESBYTYPE', new Array<number>(MAX_RELATIONSHIPS + 1).fill(34));
        const overLimitLegacy: IfcDataStore = {
            ...validBase,
            selectionRelationshipIndex: undefined,
            entityIndex: { ...validBase.entityIndex, byType },
        };
        const overLimitEmpty = extractMaterialVolumes(overLimitLegacy, 10, new MutablePropertyView(null, 'm'));
        expect(overLimitEmpty).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(overLimitLegacy, 10)).toEqual(overLimitEmpty);
    });

    it('retries unexpected source relationship read failures to match the view path (#13363)', async () => {
        const retryBase = await parse(`#13=IFCWALL('w2',$,'Wall2',$,$,$,$,$,$);
#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt1',$,$,$,(#10,#13),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,#13),#11);
#75=IFCRELDEFINESBYTYPE('rt2',$,$,$,(#99),#30);`);
        const makeRetryStore = () => {
            let reads = 0;
            const store: IfcDataStore = {
                ...retryBase,
                selectionRelationshipIndex: {
                    ...retryBase.selectionRelationshipIndex!,
                    retryTypeRows: [75],
                },
                getEntity: id => {
                    if (id === 75) {
                        reads++;
                        if (reads === 1) throw new Error('unexpected source read failure');
                    }
                    return retryBase.getEntity(id);
                },
            };
            return { store, getReads: () => reads };
        };
        const viewRetry = makeRetryStore();
        expect(() => extractMaterialVolumes(viewRetry.store, 10, new MutablePropertyView(null, 'm')))
            .toThrow('unexpected source read failure');
        const retryViewExpected = extractMaterialVolumes(viewRetry.store, 10, new MutablePropertyView(null, 'm'));
        expect(retryViewExpected).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        expect(viewRetry.getReads()).toBe(3);

        const sourceRetry = makeRetryStore();
        expect(() => extractMaterialVolumes(sourceRetry.store, 10))
            .toThrow('unexpected source read failure');
        expect(extractMaterialVolumes(sourceRetry.store, 10)).toEqual(retryViewExpected);
        expect(sourceRetry.getReads()).toBe(3);

        const lookupBase = await parse(`#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#76=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#10),#32);`);
        const makeLookupStore = () => {
            let reads = 0;
            const store: IfcDataStore = {
                ...lookupBase,
                selectionRelationshipIndex: {
                    ...lookupBase.selectionRelationshipIndex!,
                    exceptionalSubjects: new Map([[10, [76]]]),
                    retryTypeRows: [],
                },
                getEntity: id => {
                    if (id === 76) {
                        reads++;
                        if (reads === 1) throw new Error('unexpected lookup failure');
                    }
                    return lookupBase.getEntity(id);
                },
            };
            return { store, getReads: () => reads };
        };
        const viewLookup = makeLookupStore();
        const lookupView = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(viewLookup.store, 10, lookupView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });
        const lookupViewExpected = extractMaterialVolumes(viewLookup.store, 10, lookupView);
        expect(lookupViewExpected).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
        expect(viewLookup.getReads()).toBe(2);

        const sourceLookup = makeLookupStore();
        expect(extractMaterialVolumes(sourceLookup.store, 10)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });
        expect(extractMaterialVolumes(sourceLookup.store, 10)).toEqual(lookupViewExpected);
        expect(sourceLookup.getReads()).toBe(2);

        const typeLookupBase = await parse(`#13=IFCWALL('w2',$,'Wall2',$,$,$,$,$,$);
#30=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10,#13),#30);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,#13),#11);
#76=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#30),#32);`);
        const makeTypeLookupStore = (failCount: number) => {
            let reads = 0;
            const store: IfcDataStore = {
                ...typeLookupBase,
                selectionRelationshipIndex: {
                    ...typeLookupBase.selectionRelationshipIndex!,
                    exceptionalSubjects: new Map([[30, [76]]]),
                    retryTypeRows: [],
                },
                getEntity: id => {
                    if (id === 76) {
                        reads++;
                        if (reads <= failCount) throw new Error('unexpected type lookup failure');
                    }
                    return typeLookupBase.getEntity(id);
                },
            };
            return { store, getReads: () => reads };
        };
        const viewTypeLookup = makeTypeLookupStore(2);
        const viewWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let typeViewRecovered: ReturnType<typeof extractMaterialVolumes>;
        try {
            expect(extractMaterialVolumes(viewTypeLookup.store, 10, new MutablePropertyView(null, 'm')))
                .toMatchObject({ elementVolume: null, complete: false });
            expect(extractMaterialVolumes(viewTypeLookup.store, 10, new MutablePropertyView(null, 'm')))
                .toMatchObject({ elementVolume: null, complete: false });
            typeViewRecovered = extractMaterialVolumes(viewTypeLookup.store, 10, new MutablePropertyView(null, 'm'));
            expect(typeViewRecovered).toMatchObject({ elementVolume: 8, volumeSource: 'NetVolume', complete: true });
            expect(viewTypeLookup.getReads()).toBe(3);
        } finally {
            viewWarnSpy.mockRestore();
        }

        const sourceTypeLookup = makeTypeLookupStore(2);
        const sourceWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(extractMaterialVolumes(sourceTypeLookup.store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(extractMaterialVolumes(sourceTypeLookup.store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(sourceWarnSpy).toHaveBeenCalledTimes(1);
            expect(extractMaterialVolumes(sourceTypeLookup.store, 10)).toEqual(typeViewRecovered);
            expect(sourceTypeLookup.getReads()).toBe(3);
        } finally {
            sourceWarnSpy.mockRestore();
        }

        // Permanent CurrentQuantityRefusal outcomes remain cached per store, while SOURCE_ONLY_VIEW does not retain null getEntity rows in selectionRelationshipOverlay.
        let refusalReads = 0;
        const refusalStore: IfcDataStore = {
            ...retryBase,
            selectionRelationshipIndex: {
                ...retryBase.selectionRelationshipIndex!,
                retryTypeRows: [75],
            },
            getEntity: id => {
                if (id === 75) {
                    refusalReads++;
                    return null;
                }
                return retryBase.getEntity(id);
            },
        };
        const refusal10 = extractMaterialVolumes(refusalStore, 10);
        expect(refusalReads).toBe(2);
        const refusal13 = extractMaterialVolumes(refusalStore, 13);
        expect(refusalReads).toBe(3);
        expect(readCurrentTypeQuantities(refusalStore, 13, SOURCE_ONLY_VIEW).status).toBe('unavailable');
        expect(refusalReads).toBe(3);
        expect(refusal10).toMatchObject({ elementVolume: null, complete: false });
        expect(refusal10).toEqual(extractMaterialVolumes(refusalStore, 10, new MutablePropertyView(null, 'm')));
        expect(refusal13).toEqual(extractMaterialVolumes(refusalStore, 13, new MutablePropertyView(null, 'm')));
    });

    it('resolves multi-type elements in source byte order regardless of graph order or retry rows (#13363)', async () => {
        const base = await parse(`#30=IFCWALLTYPE('t1',$,'Type30',$,$,(#40),$,$,$,.STANDARD.);
#40=IFCELEMENTQUANTITY('q1',$,'Qto_WallBaseQuantities',$,$,(#41));
#41=IFCQUANTITYVOLUME('NetVolume',$,#4,20.,$);
#31=IFCWALLTYPE('t2',$,'Type31',$,$,(#42),$,$,$,.STANDARD.);
#42=IFCELEMENTQUANTITY('q2',$,'Qto_WallBaseQuantities',$,$,(#43));
#43=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#50=IFCRELDEFINESBYTYPE('rt1',$,$,$,(#10),#30);
#51=IFCRELDEFINESBYTYPE('rt2',$,$,$,(#10),#31);
#52=IFCRELDEFINESBYTYPE('rt3',$,$,$,(#99),#31);`);
        const builder = new RelationshipGraphBuilder();
        builder.addEdge(31, 10, RelationshipType.DefinesByType, 51);
        builder.addEdge(30, 10, RelationshipType.DefinesByType, 50);
        builder.addEdge(31, 99, RelationshipType.DefinesByType, 52);
        builder.addEdge(11, 10, RelationshipType.AssociatesMaterial, 35);
        const reorderedGraph = builder.build();
        expect(reorderedGraph.getRelated(10, RelationshipType.DefinesByType, 'inverse')).toEqual([31, 30]);

        const reorderedStore: IfcDataStore = {
            ...base,
            relationships: reorderedGraph,
        };
        const retryReorderedStore: IfcDataStore = {
            ...base,
            relationships: reorderedGraph,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                retryTypeRows: [52],
            },
        };
        for (const store of [reorderedStore, retryReorderedStore]) {
            const emptyResult = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
            expect(emptyResult).toMatchObject({ elementVolume: 20, volumeSource: 'NetVolume', complete: true });
            expect(extractMaterialVolumes(store, 10)).toEqual(emptyResult);
        }
    });

    it('refuses strict source type reads when definitions exceed MAX_TYPE_DEFINITIONS (#13363)', async () => {
        const psetCount = 257;
        const psetDefs = Array.from({ length: psetCount }, (_, i) => `#${400 + i}=IFCPROPERTYSET('ps${i}',$,'Pset_${i}',$,());`).join('\n');
        const psetRefs = Array.from({ length: psetCount }, (_, i) => `#${400 + i}`).join(',');
        const ownStore = await parse(`${layers}
#300=IFCWALLTYPE('t',$,'WallType',$,$,(#301,${psetRefs}),$,$,$,.STANDARD.);
#301=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#302));
#302=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#303=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#300);
${psetDefs}`);
        const ownEmptyView = extractMaterialVolumes(ownStore, 10, new MutablePropertyView(null, 'm'));
        expect(ownEmptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(ownStore, 10)).toEqual(ownEmptyView);
        expect(extractTypeQuantitiesOnDemand(ownStore, 10)?.quantities[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });
        expect(extractTypeEntityOwnQuantities(ownStore, 300)[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });

        const relStore = await parse(`${layers}
#300=IFCWALLTYPE('t',$,'WallType',$,$,(#301),$,$,$,.STANDARD.);
#301=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#302));
#302=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#303=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#300);
#304=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#300),(${psetRefs}));
${psetDefs}`, '#3,#4', 'IFC4X3');
        const relEmptyView = extractMaterialVolumes(relStore, 10, new MutablePropertyView(null, 'm'));
        expect(relEmptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(relStore, 10)).toEqual(relEmptyView);
    });

    it('refuses strict source type quantity members invalid under view checks (#13363)', async () => {
        const cases = [
            { label: 'empty Name', member: "#73=IFCQUANTITYLENGTH('',$,$,1.0,$);" },
            { label: 'unknown class', member: "#73=IFCQUANTITYCUSTOM('Other',$,$,1.0,$);" },
            { label: 'non-numeric value', member: "#73=IFCQUANTITYLENGTH('Length',$,$,'bad',$);" },
            { label: 'non-finite value', member: "#73=IFCQUANTITYLENGTH('Length',$,$,1.0E400,$);" },
            { label: 'negative volume', member: "#73=IFCQUANTITYVOLUME('GrossVolume',$,$,-1.0,$);" },
        ] as const;

        for (const { label, member } of cases) {
            const store = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,#73));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
${member}
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
            const emptyView = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
            expect(emptyView, label).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
            expect(extractMaterialVolumes(store, 10), label).toEqual(emptyView);

            if (label === 'empty Name') {
                const expectedQsets = [{
                    name: 'Qto_WallBaseQuantities',
                    globalId: 'qt',
                    quantities: [{ name: 'NetVolume', type: QuantityType.Volume, value: 2 }],
                }];
                expect(extractTypeQuantitiesOnDemand(store, 10)).toEqual({
                    typeName: 'Type',
                    typeId: 70,
                    quantities: expectedQsets,
                });
                expect(extractTypeEntityOwnQuantities(store, 70)).toEqual(expectedQsets);
            }
        }

        // Omitted STEP ($) is a valueless placeholder (#16209), not an invalid member:
        // it must not refuse a valid measured sibling NetVolume, nor measure itself as 0.
        const missingSiblingStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,#73));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#73=IFCQUANTITYLENGTH('Length',$,$,$,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        const missingSiblingEmptyView = extractMaterialVolumes(missingSiblingStore, 10, new MutablePropertyView(null, 'm'));
        expect(missingSiblingEmptyView, 'missing sibling value').toMatchObject({
            elementVolume: 2,
            volumeSource: 'NetVolume',
            complete: true,
        });
        expect(extractMaterialVolumes(missingSiblingStore, 10), 'missing sibling value').toEqual(missingSiblingEmptyView);

        const missingVolumeStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,$,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        const missingVolumeEmptyView = extractMaterialVolumes(missingVolumeStore, 10, new MutablePropertyView(null, 'm'));
        expect(missingVolumeEmptyView, 'missing volume value').toMatchObject({
            elementVolume: null,
            volumeSource: null,
            complete: true,
        });
        expect(extractMaterialVolumes(missingVolumeStore, 10), 'missing volume value').toEqual(missingVolumeEmptyView);
    });

    it('refuses strict source type reads on dangling or undecodable top-level quantity members to match empty view (#13363)', async () => {
        const expectedQsets = [{
            name: 'Qto_WallBaseQuantities',
            globalId: 'qt',
            quantities: [{ name: 'NetVolume', type: QuantityType.Volume, value: 2 }],
        }];

        const danglingStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,#999));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        const danglingEmptyView = extractMaterialVolumes(danglingStore, 10, new MutablePropertyView(null, 'm'));
        expect(danglingEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(danglingStore, 10)).toEqual(danglingEmptyView);
        expect(extractTypeQuantitiesOnDemand(danglingStore, 10)).toEqual({
            typeName: 'Type',
            typeId: 70,
            quantities: expectedQsets,
        });
        expect(extractTypeEntityOwnQuantities(danglingStore, 70)).toEqual(expectedQsets);

        const corruptStore = corruptEntity(await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,#73));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#73=IFCQUANTITYLENGTH('Length',$,$,1.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`), 73);
        const corruptEmptyView = extractMaterialVolumes(corruptStore, 10, new MutablePropertyView(null, 'm'));
        expect(corruptEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(corruptStore, 10)).toEqual(corruptEmptyView);
        expect(extractTypeQuantitiesOnDemand(corruptStore, 10)).toEqual({
            typeName: 'Type',
            typeId: 70,
            quantities: expectedQsets,
        });
        expect(extractTypeEntityOwnQuantities(corruptStore, 70)).toEqual(expectedQsets);
    });

    it('refuses strict source type reads on empty or null Quantities lists to match empty view (#13363)', async () => {
        const expectedQsets = [{
            name: 'Qto_WallBaseQuantities',
            globalId: 'qt',
            quantities: [{ name: 'NetVolume', type: QuantityType.Volume, value: 2 }],
        }];

        for (const emptySlot of ['()', '$']) {
            const store = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71,#75),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#75=IFCELEMENTQUANTITY('qe',$,'Qto_Empty',$,$,${emptySlot});
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
            const emptyView = extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'));
            expect(emptyView, emptySlot).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
            expect(extractMaterialVolumes(store, 10), emptySlot).toEqual(emptyView);
            expect(extractTypeQuantitiesOnDemand(store, 10)).toEqual({
                typeName: 'Type',
                typeId: 70,
                quantities: expectedQsets,
            });
            expect(extractTypeEntityOwnQuantities(store, 70)).toEqual(expectedQsets);
        }
    });

    it('enforces MAX_QUANTITY_REFERENCES and MAX_UNIT_READS on strict source type reads to match empty view (#13363)', async () => {
        const excessRefs = Array(4096).fill('#73').join(',');
        const refsStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,${excessRefs}));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#73=IFCQUANTITYCOUNT('C',$,$,1.,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        const refsEmptyView = extractMaterialVolumes(refsStore, 10, new MutablePropertyView(null, 'm'));
        expect(refsEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(refsStore, 10)).toEqual(refsEmptyView);
        expect(extractTypeQuantitiesOnDemand(refsStore, 10)?.quantities[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });

        const unitCount = 513;
        const unitDefs = Array.from({ length: unitCount }, (_, i) => `#${1000 + i}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`).join('\n');
        const qtyDefs = Array.from({ length: unitCount }, (_, i) => `#${2000 + i}=IFCQUANTITYLENGTH('L${i}',$,#${1000 + i},1.,$);`).join('\n');
        const qtyRefs = Array.from({ length: unitCount }, (_, i) => `#${2000 + i}`).join(',');
        const unitsStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,${qtyRefs}));
#72=IFCQUANTITYVOLUME('NetVolume',$,#4,2.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);
${unitDefs}
${qtyDefs}`);
        const unitsEmptyView = extractMaterialVolumes(unitsStore, 10, new MutablePropertyView(null, 'm'));
        expect(unitsEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(unitsStore, 10)).toEqual(unitsEmptyView);
        expect(extractTypeQuantitiesOnDemand(unitsStore, 10)?.quantities[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });
    });

    it('refuses strict source type reads on non-array HasPropertySets or unextractable type entity to match empty view (#13363)', async () => {
        const badSlotStore = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,'bad',$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#70),#71);`);
        const badSlotEmptyView = extractMaterialVolumes(badSlotStore, 10, new MutablePropertyView(null, 'm'));
        expect(badSlotEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(badSlotStore, 10)).toEqual(badSlotEmptyView);
        expect(extractTypeQuantitiesOnDemand(badSlotStore, 10)?.quantities[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });

        const corruptTypeStore = corruptEntity(await parse(`${layers}
#70=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#70),#71);`), 70);
        const corruptTypeEmptyView = extractMaterialVolumes(corruptTypeStore, 10, new MutablePropertyView(null, 'm'));
        expect(corruptTypeEmptyView).toMatchObject({ elementVolume: null, volumeSource: null, complete: false });
        expect(extractMaterialVolumes(corruptTypeStore, 10)).toEqual(corruptTypeEmptyView);
        expect(extractTypeQuantitiesOnDemand(corruptTypeStore, 10)?.quantities[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });
    });

    it('matches empty view on strict source occurrence limits and isolates SOURCE_ONLY_VIEW caches across stores (#13363)', async () => {
        const setCount = 257;
        const extraSets = Array.from({ length: setCount - 1 }, (_, i) =>
            `#${300 + i}=IFCELEMENTQUANTITY('qs${i}',$,'Qto_Extra_${i}',$,$,(#73));`,
        ).join('\n');
        const extraSetRefs = Array.from({ length: setCount - 1 }, (_, i) => `#${300 + i}`).join(',');
        const manySetsStore = await parse(`${layers}
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#73=IFCQUANTITYCOUNT('C',$,$,1.,$);
${extraSets}
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#10),(#71,${extraSetRefs}));`, '#3,#4', 'IFC4X3');
        const manySetsEmptyView = extractMaterialVolumes(manySetsStore, 10, new MutablePropertyView(null, 'm'));
        expect(manySetsEmptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(manySetsStore, 10)).toEqual(manySetsEmptyView);
        expect(extractQuantitiesOnDemand(manySetsStore, 10)[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });

        const excessRefs = Array(4096).fill('#73').join(',');
        const occRefsStore = await parse(`${layers}
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72,${excessRefs}));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#73=IFCQUANTITYCOUNT('C',$,$,1.,$);
#75=IFCRELDEFINESBYPROPERTIES('rp',$,$,$,(#10),#71);`);
        const occRefsEmptyView = extractMaterialVolumes(occRefsStore, 10, new MutablePropertyView(null, 'm'));
        expect(occRefsEmptyView).toMatchObject({ elementVolume: null, complete: false });
        expect(extractMaterialVolumes(occRefsStore, 10)).toEqual(occRefsEmptyView);
        expect(extractQuantitiesOnDemand(occRefsStore, 10)[0]?.quantities[0]).toMatchObject({
            name: 'NetVolume',
            value: 2,
        });

        const storeA = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'TypeA',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,2.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        const storeB = await parse(`${layers}
#70=IFCWALLTYPE('t',$,'TypeB',$,$,(#71),$,$,$,.STANDARD.);
#71=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#72));
#72=IFCQUANTITYVOLUME('NetVolume',$,$,9.0,$);
#74=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#70);`);
        expect(extractMaterialVolumes(storeA, 10)).toMatchObject({ elementVolume: 2, complete: true });
        expect(extractMaterialVolumes(storeB, 10)).toMatchObject({ elementVolume: 9, complete: true });
        expect(extractMaterialVolumes(storeA, 10)).toMatchObject({ elementVolume: 2, complete: true });
        expect(extractMaterialVolumes(storeB, 10)).toMatchObject({ elementVolume: 9, complete: true });
    });

    it('returns incomplete without throwing when quantitySetInventoryDiffers hits non-refusal retry-row errors and recovers on transient failures (#13363)', async () => {
        const base = await parse(`#13=IFCWALL('w2',$,'Wall2',$,$,$,$,$,$);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#36=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#32);
#40=IFCPROPERTYSET('ps',$,'Pset_WallCommon',$,());
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#13),(#40,#32));`, '#3,#4', 'IFC4X3');

        const makeAlwaysThrowingStore = () => {
            let reads = 0;
            const store: IfcDataStore = {
                ...base,
                selectionRelationshipIndex: {
                    ...base.selectionRelationshipIndex!,
                    retryTypeRows: [75],
                },
                getEntity: id => {
                    if (id === 40) {
                        reads++;
                        throw new TypeError('always failing retry row decode');
                    }
                    return base.getEntity(id);
                },
            };
            return { store, getReads: () => reads };
        };

        for (const view of [undefined, new MutablePropertyView(null, 'm')]) {
            const alwaysThrowing = makeAlwaysThrowingStore();
            expect(extractMaterialVolumes(alwaysThrowing.store, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
            expect(extractMaterialVolumes(alwaysThrowing.store, 10, view)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: false,
            });
            expect(alwaysThrowing.getReads()).toBe(2);
            expect(quantitySetInventoryDiffers(alwaysThrowing.store, [10], view ?? SOURCE_ONLY_VIEW, [32])).toBe(true);
            expect(alwaysThrowing.getReads()).toBe(3);
        }

        const makeTransientStore = () => {
            let reads = 0;
            const store: IfcDataStore = {
                ...base,
                selectionRelationshipIndex: {
                    ...base.selectionRelationshipIndex!,
                    retryTypeRows: [75],
                },
                getEntity: id => {
                    if (id === 40) {
                        reads++;
                        if (reads === 1) throw new TypeError('transient retry row decode');
                    }
                    return base.getEntity(id);
                },
            };
            return { store, getReads: () => reads };
        };

        const noViewTransient = makeTransientStore();
        expect(extractMaterialVolumes(noViewTransient.store, 10)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });
        expect(noViewTransient.getReads()).toBe(1);
        expect(extractMaterialVolumes(noViewTransient.store, 10)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
        expect(noViewTransient.getReads()).toBe(2);

        const emptyViewTransient = makeTransientStore();
        const emptyView = new MutablePropertyView(null, 'm');
        expect(extractMaterialVolumes(emptyViewTransient.store, 10, emptyView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: false,
        });
        expect(emptyViewTransient.getReads()).toBe(1);
        expect(extractMaterialVolumes(emptyViewTransient.store, 10, emptyView)).toMatchObject({
            elementVolume: 8,
            volumeSource: 'NetVolume',
            complete: true,
        });
        expect(emptyViewTransient.getReads()).toBe(2);
    });

    it('does not retain effectiveMetadataRecord rows for SOURCE_ONLY_VIEW across no-view reads (#13363)', async () => {
        const store = await parse(`#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#22));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#21=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(#10),#20);`);
        const getEntitySpy = vi.spyOn(store, 'getEntity');
        try {
            expect(effectiveMetadataRecord(store, 20, SOURCE_ONLY_VIEW)?.type).toBe('IfcElementQuantity');
            expect(effectiveMetadataRecord(store, 20, SOURCE_ONLY_VIEW)?.type).toBe('IfcElementQuantity');
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 20)).toHaveLength(2);

            getEntitySpy.mockClear();
            expect(extractMaterialVolumes(store, 10)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
            expect(extractMaterialVolumes(store, 10)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 20).length).toBeGreaterThanOrEqual(2);

            getEntitySpy.mockClear();
            const view = new MutablePropertyView(null, 'm');
            expect(effectiveMetadataRecord(store, 20, view)?.type).toBe('IfcElementQuantity');
            expect(effectiveMetadataRecord(store, 20, view)?.type).toBe('IfcElementQuantity');
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 20)).toHaveLength(1);
        } finally {
            getEntitySpy.mockRestore();
        }
    });

    it('avoids decoding unedited attached IfcPropertySets in quantitySetInventoryDiffers (#13363)', async () => {
        const store = await parse(`#31=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELDEFINESBYPROPERTIES('ro1',$,$,$,(#10),#32);
#40=IFCPROPERTYSET('p1',$,'Pset_A',$,(#42));
#41=IFCPROPERTYSET('p2',$,'Pset_B',$,(#42));
#42=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#36=IFCRELDEFINESBYPROPERTIES('ro2',$,$,$,(#10),#40);
#37=IFCRELDEFINESBYPROPERTIES('ro3',$,$,$,(#10),#41);`);

        const getEntitySpy = vi.spyOn(store, 'getEntity');
        const extractSpy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
        try {
            expect(extractMaterialVolumes(store, 10)).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
            expect(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                elementVolume: 8,
                volumeSource: 'NetVolume',
                complete: true,
            });
            expect(quantitySetInventoryDiffers(store, [10], SOURCE_ONLY_VIEW, [32])).toBe(false);
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 40 || id === 41)).toHaveLength(0);
            expect(extractSpy.mock.calls.filter(([ref]) => ref.expressId === 40 || ref.expressId === 41)).toHaveLength(0);
        } finally {
            getEntitySpy.mockRestore();
            extractSpy.mockRestore();
        }

        const retypedView = new MutablePropertyView(null, 'm');
        retypedView.setEntityType(40, 'IfcElementQuantity', null, 'IfcPropertySet');
        expect(quantitySetInventoryDiffers(store, [10], retypedView, [32])).toBe(true);

        const createdView = new MutablePropertyView(null, 'm');
        createdView.setExpressIdWatermark(100);
        const qset = createdView.createEntity('IFCELEMENTQUANTITY', ['qnew', null, 'Qto_Added', null, null, []]);
        createdView.createEntity('IFCRELDEFINESBYPROPERTIES', ['rnew', null, null, null, [10], qset.expressId]);
        expect(quantitySetInventoryDiffers(store, [10], createdView, [32])).toBe(true);

        const attrEditedView = new MutablePropertyView(null, 'm');
        attrEditedView.setAttribute(40, 'Name', 'Pset_Renamed');
        expect(quantitySetInventoryDiffers(store, [10], attrEditedView, [32])).toBe(false);

        expect(quantitySetInventoryDiffers(store, [10], SOURCE_ONLY_VIEW, [32, 999])).toBe(true);
    });

    it('caches unindexed retryTypeRows member lookups across many owners while preserving null-as-dangling and invalidation (#13363)', async () => {
        const owners = Array.from({ length: 20 }, (_, i) => 100 + i);
        const ownerLines = owners.map(id => `#${id}=IFCWALL('w${id}',$,'Wall${id}',$,$,$,$,$,$);`).join('\n');
        const ownerRefs = owners.map(id => `#${id}`).join(',');
        const base = await parse(`${ownerLines}
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#35=IFCRELASSOCIATESMATERIAL('a',$,$,$,(${ownerRefs}),#11);
#36=IFCRELDEFINESBYPROPERTIES('ro',$,$,$,(${ownerRefs}),#32);
#75=IFCRELDEFINESBYPROPERTIES('rx',$,$,$,(#100,'bad'),#999);
#76=IFCRELDEFINESBYPROPERTIES('ry',$,$,$,(#101),#32);`, '#3,#4', 'IFC4X3');
        expect(Array.from(base.relationships.forward.edgeRelIds)).not.toContain(75);

        let reads75 = 0;
        let reads76 = 0;
        const cachedStore: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [75, 76],
            },
            getEntity: id => {
                if (id === 75) reads75++;
                if (id === 76) reads76++;
                return base.getEntity(id);
            },
        };

        const emptyView = new MutablePropertyView(null, 'm');
        for (const view of [undefined, emptyView]) {
            for (const ownerId of owners) {
                expect(hasDanglingDefinedTarget(cachedStore, ownerId, view)).toBe(ownerId === 100);
            }
        }
        expect(reads75).toBe(1);
        expect(reads76).toBe(1);

        emptyView.deleteEntity(999);
        expect(hasDanglingDefinedTarget(cachedStore, 100, emptyView)).toBe(false);

        let nullReads = 0;
        const nullStore: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [75],
            },
            getEntity: id => {
                if (id === 75) {
                    nullReads++;
                    return null;
                }
                return base.getEntity(id);
            },
        };
        for (const ownerId of owners) {
            expect(hasDanglingDefinedTarget(nullStore, ownerId)).toBe(true);
        }
        expect(nullReads).toBe(1);

        let sourceSwapReads = 0;
        const sourceSwapStore: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [76],
            },
            getEntity: id => {
                if (id === 76) sourceSwapReads++;
                return base.getEntity(id);
            },
        };
        expect(hasDanglingDefinedTarget(sourceSwapStore, 102)).toBe(false);
        expect(sourceSwapReads).toBe(1);
        const bytes = sourceSwapStore.source.slice(0, sourceSwapStore.source.length).slice();
        sourceSwapStore.source = contiguousSourceBytes(bytes);
        expect(hasDanglingDefinedTarget(sourceSwapStore, 102)).toBe(false);
        expect(sourceSwapReads).toBe(2);

        let transientReads = 0;
        const transientStore: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: {
                ...base.selectionRelationshipIndex!,
                exceptionalSubjects: new Map(),
                retryTypeRows: [76],
            },
            getEntity: id => {
                if (id === 76) {
                    transientReads++;
                    if (transientReads === 1) throw new TypeError('transient retry row failure');
                }
                return base.getEntity(id);
            },
        };
        expect(hasDanglingDefinedTarget(transientStore, 102)).toBe(true);
        expect(hasDanglingDefinedTarget(transientStore, 102)).toBe(false);
        expect(transientReads).toBe(2);
    });

    it('removes onComplex from readTypeQuantitiesForElement while preserving complex-child refusal (#13363)', async () => {
        const store = await parse(`#30=IFCWALLTYPE('t',$,'Type',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCELEMENTQUANTITY('qt',$,'Qto_WallBaseQuantities',$,$,(#33,#60,#61));
#33=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10),#30);
#60=IFCPHYSICALCOMPLEXQUANTITY('Skin',$,(#62),'Part',$,$);
#61=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#999),'Part',$,$);
#62=IFCQUANTITYLENGTH('Width',$,$,125.,$);`);
        const expected = {
            typeName: 'Type',
            typeId: 30,
            quantities: [{
                name: 'Qto_WallBaseQuantities',
                globalId: 'qt',
                quantities: [{
                    name: 'NetVolume',
                    type: QuantityType.Volume,
                    value: 8,
                    explicitUnit: 'm³',
                    explicitUnitSiScale: 1,
                }],
            }],
        };
        expect(readTypeQuantitiesForElement(store, 10)).toEqual({ quantities: expected, refused: true });
        expect(extractTypeQuantitiesOnDemand(store, 10)).toEqual(expected);
    });

    it('dedupes warnedReads by error message so distinct SOURCE_ONLY_VIEW failures each warn once (#13363)', async () => {
        const base = await parse(`#20=IFCWALL('w2',$,'Wall2',$,$,$,$,$,$);
#35=IFCRELASSOCIATESMATERIAL('a1',$,$,$,(#10,#20),#11);
#70=IFCWALLTYPE('t1',$,'Type70',$,$,$,$,$,$,.STANDARD.);
#74=IFCRELDEFINESBYTYPE('rt1',$,$,$,(#10),#70);
#80=IFCWALLTYPE('t2',$,'Type80',$,$,$,$,$,$,.STANDARD.);
#84=IFCRELDEFINESBYTYPE('rt2',$,$,$,(#20),#80);`);
        const store: IfcDataStore = {
            ...base,
            getEntity: id => {
                if (id === 70) throw new TypeError('type #70 decode failed');
                if (id === 80) throw new TypeError('type #80 decode failed');
                return base.getEntity(id);
            },
        };
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(warnSpy.mock.calls[0]?.[1]).toBeInstanceOf(TypeError);
            expect((warnSpy.mock.calls[0]?.[1] as TypeError | undefined)?.message).toBe('type #70 decode failed');

            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(1);

            expect(extractMaterialVolumes(store, 20)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(warnSpy.mock.calls[1]?.[1]).toBeInstanceOf(TypeError);
            expect((warnSpy.mock.calls[1]?.[1] as TypeError | undefined)?.message).toBe('type #80 decode failed');

            expect(extractMaterialVolumes(store, 20)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(2);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('guards String(error) in warnTypeQuantityReadFailure when an unstringifiable object is thrown (#13363)', async () => {
        const base = await parse(`#35=IFCRELASSOCIATESMATERIAL('a1',$,$,$,(#10),#11);
#70=IFCWALLTYPE('t1',$,'Type70',$,$,$,$,$,$,.STANDARD.);
#74=IFCRELDEFINESBYTYPE('rt1',$,$,$,(#10),#70);`);
        const store: IfcDataStore = {
            ...base,
            getEntity: id => {
                if (id === 70) throw Object.create(null);
                return base.getEntity(id);
            },
        };
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(1);

            expect(extractMaterialVolumes(store, 10)).toMatchObject({ elementVolume: null, complete: false });
            expect(warnSpy).toHaveBeenCalledTimes(1);

            expect(extractMaterialVolumes(store, 10, new MutablePropertyView(null, 'm'))).toMatchObject({
                elementVolume: null,
                complete: false,
            });
            expect(warnSpy).toHaveBeenCalledTimes(2);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('matches empty view for unindexed material and type relationships on indexed and legacy stores (#13363)', async () => {
        const occQty = `#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#22));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#20);`;
        // A comment holding `(` in a record head is trivia, so these rows are
        // indexed and read like the same rows without it (#13685), not unindexed.
        const headRows = (comment: string) => `${occQty}
#31=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#34=IFCRELDEFINESBYTYPE${comment}('rt',$,$,$,(#10),#31);
#51=IFCRELASSOCIATESMATERIAL${comment}('a',$,$,$,(#10),#11);`;
        const commentedHeads = await parse(headRows(' /* see (A */ '));
        const plainHeads = await parse(headRows(''));
        expect(Array.from(commentedHeads.relationships.forward.edgeRelIds)).toEqual(expect.arrayContaining([34, 51]));
        expect(extractMaterialVolumes(commentedHeads, 10)).toEqual(extractMaterialVolumes(plainHeads, 10));
        expect(extractMaterialVolumes(commentedHeads, 10)).toMatchObject({ elementVolume: 8, complete: true });
        expect(extractMaterialVolumes(commentedHeads, 10).associations.map(a => a.definitionId)).toEqual([11]);

        const cases = [
            {
                name: 'malformed member in IFCRELASSOCIATESMATERIAL',
                unindexedRelId: 51,
                body: `${occQty}
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10,'bad'),#11);`,
                expectedComplete: true,
            },
            {
                name: 'malformed member in IFCRELDEFINESBYTYPE',
                unindexedRelId: 34,
                body: `${occQty}
#31=IFCWALLTYPE('t',$,'Type',$,$,$,$,$,$,.STANDARD.);
#34=IFCRELDEFINESBYTYPE('rt',$,$,$,(#10,'bad'),#31);
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#31),#11);`,
                expectedComplete: false,
            },
        ];

        for (const testCase of cases) {
            const indexed = await parse(testCase.body);
            expect(Array.from(indexed.relationships.forward.edgeRelIds), testCase.name).not.toContain(testCase.unindexedRelId);
            const legacy: IfcDataStore = { ...indexed, selectionRelationshipIndex: undefined };
            for (const candidate of [indexed, legacy]) {
                const emptyView = extractMaterialVolumes(candidate, 10, new MutablePropertyView(null, 'm'));
                expect(emptyView.associations.map(a => a.definitionId), testCase.name).toEqual([11]);
                expect(emptyView, testCase.name).toMatchObject({ elementVolume: 8, complete: testCase.expectedComplete });
                expect(extractMaterialVolumes(candidate, 10), testCase.name).toEqual(emptyView);
            }
        }

        // Material-only view edits still flow through materialAssignmentState rather than falling back to SOURCE_ONLY_VIEW.
        const directStore = await parse(`${occQty}
#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);`);
        const materialOnlyView = {
            isDeleted: (id: number) => id === 51,
            getNewEntities: () => [],
            getPositionalMutationsForEntity: () => null,
        };
        expect(extractMaterialVolumes(directStore, 10, materialOnlyView)).toMatchObject({
            elementVolume: 8,
            associations: [],
            complete: false,
        });
    });

    it('does not retain records or edgesCache entries for SOURCE_ONLY_VIEW across no-view reads (#13363)', async () => {
        const store = await parse(`#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#22));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#20);`);
        const getEntitySpy = vi.spyOn(store, 'getEntity');
        const getEdgesSpy = vi.spyOn(store.relationships.inverse, 'getEdges');
        try {
            expect(materialRecordReader(store, SOURCE_ONLY_VIEW)(11)?.attributes[0]).toBe('A');
            expect(materialRecordReader(store, SOURCE_ONLY_VIEW)(11)?.attributes[0]).toBe('A');
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 11)).toHaveLength(2);

            const view = new MutablePropertyView(null, 'm');
            getEntitySpy.mockClear();
            expect(materialRecordReader(store, view)(11)?.attributes[0]).toBe('A');
            expect(materialRecordReader(store, view)(11)?.attributes[0]).toBe('A');
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 11)).toHaveLength(1);

            getEdgesSpy.mockClear();
            expect(materialAssignmentState(store, 10, SOURCE_ONLY_VIEW).defIds).toEqual([11]);
            expect(materialAssignmentState(store, 10, SOURCE_ONLY_VIEW).defIds).toEqual([11]);
            expect(getEdgesSpy.mock.calls.filter(([id, kind]) => id === 10 && kind === RelationshipType.AssociatesMaterial)).toHaveLength(2);

            getEdgesSpy.mockClear();
            expect(extractMaterialVolumes(store, 10).associations.map(a => a.definitionId)).toEqual([11]);
            expect(extractMaterialVolumes(store, 10).associations.map(a => a.definitionId)).toEqual([11]);
            expect(getEdgesSpy.mock.calls.filter(([id, kind]) => id === 10 && kind === RelationshipType.AssociatesMaterial)).toHaveLength(2);

            getEdgesSpy.mockClear();
            expect(materialAssignmentState(store, 10, view).defIds).toEqual([11]);
            expect(materialAssignmentState(store, 10, view).defIds).toEqual([11]);
            expect(getEdgesSpy.mock.calls.filter(([id, kind]) => id === 10 && kind === RelationshipType.AssociatesMaterial)).toHaveLength(1);
        } finally {
            getEntitySpy.mockRestore();
            getEdgesSpy.mockRestore();
        }
    });

    it('does not memoize selection relationship overlay or edits for SOURCE_ONLY_VIEW and recovers from transient null getEntity (#13363)', async () => {
        const store = await parse(`#51=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#22));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#20);`);
        const getEntitySpy = vi.spyOn(store, 'getEntity');
        const originalOverrideIds = SOURCE_ONLY_VIEW.getAttributeOverrideEntityIds;
        let sourceOnlyOverrideCalls = 0;
        SOURCE_ONLY_VIEW.getAttributeOverrideEntityIds = () => {
            sourceOnlyOverrideCalls++;
            return originalOverrideIds?.() ?? [];
        };
        const editsView = new MutablePropertyView(null, 'm');
        const editsOverrideSpy = vi.spyOn(editsView, 'getAttributeOverrideEntityIds');
        try {
            expect(extractMaterialVolumes(store, 10).associations.map(a => a.definitionId)).toEqual([11]);
            expect(extractMaterialVolumes(store, 10).associations.map(a => a.definitionId)).toEqual([11]);
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 51)).toHaveLength(2);

            sourceOnlyOverrideCalls = 0;
            expect([...selectionEditedRelationshipsForSubject(store, SOURCE_ONLY_VIEW, 10, ['IFCRELASSOCIATESMATERIAL'])]).toEqual([]);
            expect([...selectionEditedRelationshipsForSubject(store, SOURCE_ONLY_VIEW, 10, ['IFCRELASSOCIATESMATERIAL'])]).toEqual([]);
            expect(sourceOnlyOverrideCalls).toBe(2);

            const view = new MutablePropertyView(null, 'm');
            getEntitySpy.mockClear();
            expect(materialAssignmentState(store, 10, view).defIds).toEqual([11]);
            expect(materialAssignmentState(store, 10, view).defIds).toEqual([11]);
            expect(getEntitySpy.mock.calls.filter(([id]) => id === 51)).toHaveLength(1);

            expect([...selectionEditedRelationshipsForSubject(store, editsView, 10, ['IFCRELASSOCIATESMATERIAL'])]).toEqual([]);
            expect([...selectionEditedRelationshipsForSubject(store, editsView, 10, ['IFCRELASSOCIATESMATERIAL'])]).toEqual([]);
            expect(editsOverrideSpy).toHaveBeenCalledTimes(1);
        } finally {
            SOURCE_ONLY_VIEW.getAttributeOverrideEntityIds = originalOverrideIds;
            editsOverrideSpy.mockRestore();
            getEntitySpy.mockRestore();
        }

        let failedOnce = false;
        const transientStore: IfcDataStore = {
            ...store,
            getEntity(id) {
                if (id === 51 && !failedOnce) {
                    failedOnce = true;
                    return null;
                }
                return store.getEntity(id);
            },
        };
        const first = extractMaterialVolumes(transientStore, 10);
        expect(first.associations).toEqual([]);
        const second = extractMaterialVolumes(transientStore, 10);
        expect(second.associations.map(a => a.definitionId)).toEqual([11]);
        expect(second).toMatchObject({ elementVolume: 8, complete: true });
        expect(second).toEqual(extractMaterialVolumes(transientStore, 10, new MutablePropertyView(null, 'm')));
    });

    it('keeps no-view material volume sweeps constant per element on source-less and relationshipsPending stores (#13363)', async () => {
        const buildSweepModel = async (count: number) => {
            const wallIds: number[] = [];
            const lines = [
                "#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#22));",
                "#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);",
            ];
            for (let i = 0; i < count; i++) {
                const wallId = 100 + i;
                const matRelId = 1000 + i;
                const propRelId = 2000 + i;
                wallIds.push(wallId);
                lines.push(
                    `#${wallId}=IFCWALL('w${i}',$,'Wall${i}',$,$,$,$,$,$);`,
                    `#${matRelId}=IFCRELASSOCIATESMATERIAL('a${i}',$,$,$,(#${wallId}),#11);`,
                    `#${propRelId}=IFCRELDEFINESBYPROPERTIES('p${i}',$,$,$,(#${wallId}),#20);`,
                );
            }
            return { store: await parse(lines.join('\n')), wallIds };
        };

        const measureSweep = (
            store: IfcDataStore,
            wallIds: readonly number[],
            expected: { complete: boolean; unresolved: boolean },
        ) => {
            let materialByTypeItems = 0;
            let materialRelReads = 0;
            let warmGetEntityCalls = 0;
            let warmed = false;
            const originalByTypeGet = store.entityIndex.byType.get.bind(store.entityIndex.byType);
            const byTypeSpy = vi.spyOn(store.entityIndex.byType, 'get').mockImplementation(type => {
                const result = originalByTypeGet(type);
                if (type === 'IFCRELASSOCIATESMATERIAL' || type === 'IFCRELDEFINESBYTYPE') {
                    materialByTypeItems += result?.length ?? 0;
                }
                return result;
            });
            const originalGetEntity = store.getEntity.bind(store);
            const getEntitySpy = vi.spyOn(store, 'getEntity').mockImplementation(id => {
                if (id >= 1000 && id < 2000) materialRelReads++;
                if (warmed) warmGetEntityCalls++;
                return originalGetEntity(id);
            });
            try {
                for (let i = 0; i < wallIds.length; i++) {
                    const wallId = wallIds[i];
                    const result = extractMaterialVolumes(store, wallId);
                    expect(result.complete).toBe(expected.complete);
                    expect(result.associations.map(a => a.definitionId)).toEqual([11]);
                    expect(result.associations[0].unresolved).toBe(expected.unresolved);
                    if (i === 0) warmed = true;
                }
            } finally {
                byTypeSpy.mockRestore();
                getEntitySpy.mockRestore();
            }
            return {
                materialByTypeItems,
                materialRelReads,
                warmGetEntityPerElement: warmGetEntityCalls / (wallIds.length - 1),
            };
        };

        const small = await buildSweepModel(5);
        const large = await buildSweepModel(40);

        const smallSourceless = measureSweep(
            { ...small.store, source: EMPTY_SOURCE_BYTES },
            small.wallIds,
            { complete: false, unresolved: true },
        );
        const largeSourceless = measureSweep(
            { ...large.store, source: EMPTY_SOURCE_BYTES },
            large.wallIds,
            { complete: false, unresolved: true },
        );
        expect(smallSourceless.materialByTypeItems).toBe(0);
        expect(largeSourceless.materialByTypeItems).toBe(0);
        expect(smallSourceless.materialRelReads).toBe(0);
        expect(largeSourceless.materialRelReads).toBe(0);
        expect(largeSourceless.warmGetEntityPerElement).toBe(smallSourceless.warmGetEntityPerElement);

        const smallPending = measureSweep(
            { ...small.store, relationshipsPending: true },
            small.wallIds,
            { complete: false, unresolved: false },
        );
        const largePending = measureSweep(
            { ...large.store, relationshipsPending: true },
            large.wallIds,
            { complete: false, unresolved: false },
        );
        expect(smallPending.materialByTypeItems).toBe(0);
        expect(largePending.materialByTypeItems).toBe(0);
        expect(smallPending.materialRelReads).toBe(0);
        expect(largePending.materialRelReads).toBe(0);
        expect(largePending.warmGetEntityPerElement).toBe(smallPending.warmGetEntityPerElement);
    });

    it('preserves onDemandMaterialMap and unknown completeness for no-view reads when selectionRelationshipIds is unavailable (#13363)', async () => {
        const base = await parse(`#20=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#22));
#22=IFCQUANTITYVOLUME('NetVolume',$,#4,8.,$);
#21=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#20);`);
        expect(base.entityIndex.byType.get('IFCRELASSOCIATESMATERIAL')).toBeUndefined();

        const noRelationshipsWithMap: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: undefined,
            onDemandMaterialMap: new Map([[10, [11]]]),
        };
        Object.defineProperty(noRelationshipsWithMap, 'relationships', { value: undefined });
        expect(materialAssignmentState(noRelationshipsWithMap, 10, SOURCE_ONLY_VIEW)).toEqual({
            ownerId: 10,
            defIds: [11],
            complete: true,
        });
        const mappedResult = extractMaterialVolumes(noRelationshipsWithMap, 10);
        expect(mappedResult).toMatchObject({ elementVolume: 8, complete: true });
        expect(mappedResult.associations.map(a => a.definitionId)).toEqual([11]);

        const baseInverse = base.relationships.inverse;
        const facadeInverse: typeof baseInverse = {
            ...baseInverse,
            getTargets: baseInverse.getTargets.bind(baseInverse),
            getEdges: baseInverse.getEdges.bind(baseInverse),
            hasAnyEdges: baseInverse.hasAnyEdges.bind(baseInverse),
        };
        Object.defineProperty(facadeInverse, 'getEdges', { value: undefined });
        const facadeNoGetEdges: IfcDataStore = {
            ...base,
            relationships: { ...base.relationships, inverse: facadeInverse },
            selectionRelationshipIndex: undefined,
            onDemandMaterialMap: new Map([[10, [11]]]),
        };
        expect(materialAssignmentState(facadeNoGetEdges, 10, SOURCE_ONLY_VIEW)).toEqual({
            ownerId: 10,
            defIds: [11],
            complete: true,
        });
        const noEdgesResult = extractMaterialVolumes(facadeNoGetEdges, 10);
        expect(noEdgesResult.elementVolume).toBe(8);
        expect(noEdgesResult.associations.map(a => a.definitionId)).toEqual([11]);

        const baseForward = base.relationships.forward;
        const facadeForward: typeof baseForward = {
            ...baseForward,
            getTargets: baseForward.getTargets.bind(baseForward),
            getEdges: baseForward.getEdges.bind(baseForward),
            hasAnyEdges: baseForward.hasAnyEdges.bind(baseForward),
        };
        Object.defineProperty(facadeForward, 'edgeRelIds', { value: undefined });
        const facadeNoEdgeRelIds: IfcDataStore = {
            ...base,
            relationships: { ...base.relationships, forward: facadeForward },
            selectionRelationshipIndex: undefined,
            onDemandMaterialMap: new Map([[10, [11]]]),
        };
        expect(materialAssignmentState(facadeNoEdgeRelIds, 10, SOURCE_ONLY_VIEW)).toEqual({
            ownerId: 10,
            defIds: [11],
            complete: true,
        });
        expect(extractMaterialVolumes(facadeNoEdgeRelIds, 10).associations.map(a => a.definitionId)).toEqual([11]);

        const noRelationshipsNoMap: IfcDataStore = {
            ...base,
            selectionRelationshipIndex: undefined,
            onDemandMaterialMap: undefined,
        };
        Object.defineProperty(noRelationshipsNoMap, 'relationships', { value: undefined });
        expect(materialAssignmentState(noRelationshipsNoMap, 10, SOURCE_ONLY_VIEW)).toEqual({
            ownerId: 10,
            defIds: [],
            complete: false,
        });
        expect(extractMaterialVolumes(noRelationshipsNoMap, 10)).toMatchObject({
            elementVolume: 8,
            associations: [],
            complete: false,
        });
    });
});

const fixture = resolve(__dirname, '../../../tests/models/ara3d/ISSUE_159_kleine_Wohnung_R22.ifc');
it.skipIf(process.env.IFC_LITE_REQUIRE_FIXTURES !== '1' && !existsSync(fixture))('preserves all five layers of Revit wall #4940 (pnpm fixtures)', async () => {
    const store = await new IfcParser().parseColumnar(Uint8Array.from(readFileSync(fixture)).buffer);
    const result = extractMaterialVolumes(store, 4940);
    expect(extractMaterialVolumes(store, 4940, new MutablePropertyView(null, 'm'))).toEqual(result);
    // #4950 gives the net volume. #4998 points to #4991, whose layers #4986 through #4990
    // have thicknesses 12.5, 12.5, 75, 12.5 and 12.5 mm.
    expect(result).toMatchObject({ complete: true, volumeSource: 'NetVolume', elementVolume: 1.56725 });
    const { shares } = result.associations[0];
    expect(shares.map(s => s.materialId)).toEqual([4957, 4957, 4966, 4957, 4957]);
    expect(shares.map(s => s.fraction)).toEqual([0.1, 0.1, 0.6, 0.1, 0.1]);
    expect(shares.reduce((sum, s) => sum + (s.volume ?? 0), 0)).toBeCloseTo(1.56725, 10);
    console.table(shares.map(({ index, materialName, width, fraction, volume }) => ({ index, materialName, width, fraction, volume })));
}, 30_000);
