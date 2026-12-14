/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { IfcParser, extractAllMaterialsOnDemand, extractMaterialsOnDemand } from './index.js';

const GUID = '3wdauVJT5Fx9drrREiDqA$';

async function parse(rows: string[]) {
    const text = `ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n${rows.join('\n')}\nENDSEC;END-ISO-10303-21;`;
    const bytes = new TextEncoder().encode(text);
    return new IfcParser().parseColumnar(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        { disableWorkerScan: true },
    );
}

const COMMON = [
    '#1=IFCMATERIAL(\'Gypsum\',$,\'Board\');',
    '#2=IFCMATERIAL(\'Steel\',$,\'Metal\');',
    `#10=IFCWALL('${GUID}',$,'Wall',$,$,$,$,$,.NOTDEFINED.);`,
    `#11=IFCBEAM('${GUID.replace('3w', '3x')}',$,'Beam',$,$,$,$,$,.NOTDEFINED.);`,
];

describe('material set members that are subtypes of the member entity', () => {
    it('IfcMaterialLayerWithOffsets members keep material, thickness and name', async () => {
        const store = await parse([
            ...COMMON,
            // IfcMaterialLayerWithOffsets is an IFC4 subtype of IfcMaterialLayer (tapered layers).
            '#20=IFCMATERIALLAYERWITHOFFSETS(#1,0.0125,.F.,\'Board\',$,$,$,.AXIS2.,(0.,0.));',
            '#21=IFCMATERIALLAYER(#2,0.1,.F.,\'Stud\',$,$,$);',
            '#22=IFCMATERIALLAYERSET((#20,#21),\'Wall build-up\',$);',
            '#23=IFCRELASSOCIATESMATERIAL(\'' + GUID.replace('3w', '3y') + '\',$,$,$,(#10),#22);',
        ]);
        const info = extractMaterialsOnDemand(store, 10);
        expect(info?.type).toBe('MaterialLayerSet');
        expect(info?.unresolved).toBeUndefined();
        expect(info?.layers?.map((l) => [l.materialName, l.name])).toEqual([['Gypsum', 'Board'], ['Steel', 'Stud']]);
        expect(info?.layers?.[0].thickness).toBeCloseTo(0.0125);
        expect(info?.layers?.[0].materialCategory).toBe('Board');
    });

    it('retains source positions past invalid, missing and wrong-kind references', async () => {
        const store = await parse([...COMMON,
            "#12=IFCMATERIALLAYER(#1,0.025,.F.,'Face',$,$,$);",
            "#13=IFCMATERIALLAYERSET((#12,$,#999,#2,#12),'Stack',$);",
            "#14=IFCRELASSOCIATESMATERIAL('0Mat000000000000000014',$,$,$,(#10),#13);",
        ]);
        const [info] = extractAllMaterialsOnDemand(store, 10);
        expect(info.unresolved).toBe(true);
        expect(info.layers).toMatchObject([{ materialName: 'Gypsum' }, { materialName: 'Gypsum', sourceIndex: 5 }]);
    });

    it('marks a missing required member aggregate unresolved; an empty one or a missing optional one stays a readable empty set (#3515)', async () => {
        for (const slots of ['$', '()']) {
            const store = await parse([...COMMON,
                `#20=IFCMATERIALLAYERSET(${slots},'Stack',$);`,
                `#21=IFCMATERIALPROFILESET('Beam',$,${slots},$);`,
                `#22=IFCMATERIALCONSTITUENTSET('Parts',$,${slots});`,
                `#23=IFCMATERIALLIST(${slots});`,
                ...[20, 21, 22, 23].map(id => `#${id + 10}=IFCRELASSOCIATESMATERIAL('0Mat0000000000000000${id}',$,$,$,(#10),#${id});`),
            ]);
            const all = extractAllMaterialsOnDemand(store, 10);
            expect(all).toMatchObject([{ layers: [] }, { profiles: [] }, { constituents: [] }, { materials: [] }]);
            // Only constituents are OPTIONAL in IFC4; the other three are LIST [1:?].
            const missing = slots === '$' ? true : undefined;
            expect(all.map(m => m.unresolved)).toEqual([missing, missing, undefined, missing]);
            expect(extractMaterialsOnDemand(store, 10) ?? null).toEqual(slots === '$' ? null : expect.objectContaining({ layers: [] }));
        }
    });

    it('treats only an authored $ as an empty optional aggregate, not junk in the slot (#13351)', async () => {
        const store = await parse([...COMMON,
            "#22=IFCMATERIALCONSTITUENTSET('Parts',$,'junk');",
            "#32=IFCRELASSOCIATESMATERIAL('0Mat000000000000000032',$,$,$,(#10),#22);",
        ]);
        expect(extractAllMaterialsOnDemand(store, 10)[0]).toMatchObject({ constituents: [], unresolved: true });
    });

    it('keeps an empty IfcMaterialList visible as the primary material (#3515)', async () => {
        const store = await parse([...COMMON,
            '#23=IFCMATERIALLIST(());',
            "#33=IFCRELASSOCIATESMATERIAL('0Mat000000000000000033',$,$,$,(#10),#23);",
        ]);
        expect(extractMaterialsOnDemand(store, 10)).toEqual({ type: 'MaterialList', materials: [] });
    });

    it('IfcMaterialProfileWithOffsets members keep material and name', async () => {
        const store = await parse([
            ...COMMON,
            '#30=IFCMATERIALPROFILEWITHOFFSETS(\'Body\',$,#2,$,$,\'Cat\',(0.,0.));',
            '#31=IFCMATERIALPROFILESET(\'Duct\',$,(#30),$);',
            '#32=IFCRELASSOCIATESMATERIAL(\'' + GUID.replace('3w', '3y') + '\',$,$,$,(#11),#31);',
        ]);
        const all = extractAllMaterialsOnDemand(store, 11);
        expect(all[0]?.type).toBe('MaterialProfileSet');
        expect(all[0]?.unresolved).toBeUndefined();
        expect(all[0]?.profiles?.map((p) => [p.materialName, p.name, p.category])).toEqual([['Steel', 'Body', 'Cat']]);
    });
});

describe('direct material definitions and profile usage endpoints', () => {
    it('decodes directly assigned members, including offsets, without treating the layer material as a set name', async () => {
        const store = await parse([...COMMON,
            "#20=IFCMATERIALLAYERWITHOFFSETS(#1,0.0125,.F.,'Finish',$,$,$,.AXIS2.,(0.,0.));",
            "#21=IFCMATERIALPROFILEWITHOFFSETS('Web',$,#2,#25,$,'Core',(0.,0.));",
            "#22=IFCMATERIALCONSTITUENT('Board',$,#1,IFCNORMALISEDRATIOMEASURE(0.25),$);",
            "#25=IFCRECTANGLEPROFILEDEF(.AREA.,'R-100',$,100.,40.);",
            "#30=IFCRELASSOCIATESMATERIAL('0Rel000000000000000030',$,$,$,(#10),#20);",
            "#31=IFCRELASSOCIATESMATERIAL('0Rel000000000000000031',$,$,$,(#10),#21);",
            "#32=IFCRELASSOCIATESMATERIAL('0Rel000000000000000032',$,$,$,(#10),#22);",
        ]);
        const [layer, profile, part] = extractAllMaterialsOnDemand(store, 10);
        expect(layer.name).toBeUndefined();
        expect(layer.layers?.[0]).toMatchObject({ materialName: 'Gypsum', name: 'Finish', thickness: 0.0125 });
        expect(profile.profiles?.[0]).toMatchObject({ name: 'Web', materialName: 'Steel', profileName: 'R-100', profileType: 'IfcRectangleProfileDef' });
        expect(part.constituents?.[0]).toMatchObject({ name: 'Board', materialName: 'Gypsum', fraction: 0.25 });
    });

    it('keeps both end sets of a taper and terminates on a malformed self-reference', async () => {
        for (const end of [24, 25, 26]) {
            const store = await parse([...COMMON,
                "#20=IFCRECTANGLEPROFILEDEF(.AREA.,'Box',$,1.,0.5);",
                "#21=IFCMATERIALPROFILE('Main',$,#2,#20,$,$);",
                "#22=IFCMATERIALPROFILE('End cap',$,#1,#20,$,$);",
                "#23=IFCMATERIALPROFILESET('Start set',$,(#21),$);",
                "#24=IFCMATERIALPROFILESET('End set',$,(#22),$);",
                // An endpoint set with no profiles is a gap, matching the server (#13351).
                "#26=IFCMATERIALPROFILESET('Empty end',$,(),$);",
                `#25=IFCMATERIALPROFILESETUSAGETAPERING(#23,5,$,#${end},5);`,
                "#30=IFCRELASSOCIATESMATERIAL('0Rel000000000000000030',$,$,$,(#11),#25);",
            ]);
            const [info] = extractAllMaterialsOnDemand(store, 11);
            const rows = info.profiles?.map(p => [p.position, p.setName, p.materialName]);
            expect(rows).toEqual([['Start', 'Start set', 'Steel'], ...end === 24 ? [['End', 'End set', 'Gypsum']] : []]);
            expect(!!info.unresolved).toBe(end !== 24);
        }
    });
});

describe('constituent widths from named complex quantities', () => {
    const rows = [
        ...COMMON,
        "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
        "#4=IFCUNITASSIGNMENT((#3));",
        "#5=IFCPROJECT('0Pro000000000000000005',$,'Demo',$,$,$,$,$,#4);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#20=IFCMATERIALCONSTITUENT('Face',$,#1,0.,$);",
        "#21=IFCMATERIALCONSTITUENT('Core',$,#2,$,$);",
        "#22=IFCMATERIALCONSTITUENTSET('Assembly',$,(#20,#21));",
        "#23=IFCRELASSOCIATESMATERIAL('0Rel000000000000000023',$,$,$,(#10),#22);",
        "#30=IFCQUANTITYLENGTH('Width',$,$,100.,$);",
        "#31=IFCQUANTITYLENGTH('Width',$,#6,0.2,$);",
        "#32=IFCPHYSICALCOMPLEXQUANTITY(' FACE ',$,(#30),'Layer',$,$);",
        "#33=IFCPHYSICALCOMPLEXQUANTITY('Core',$,(#31),'Layer',$,$);",
        "#34=IFCQUANTITYLENGTH('Width',$,$,300.,$);",
        "#35=IFCELEMENTQUANTITY('0Qty000000000000000035',$,'Qto_WallBaseQuantities',$,$,(#34,#33,#32));",
        "#36=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000036',$,$,$,(#10),#35);",
    ];
    it('matches by name in reverse order, converts project and explicit units, and keeps zero fraction', async () => {
        const store = await parse(rows);
        const [info] = extractAllMaterialsOnDemand(store, 10);
        expect(info.constituents?.map(c => [c.materialName, c.thickness, c.fraction]))
            .toEqual([['Gypsum', 0.1, 0], ['Steel', 0.2, undefined]]);
    });
    it('never guesses widths for duplicate names, distinct duplicate groups or non-layer groups', async () => {
        const extraDup = [...rows, "#37=IFCPHYSICALCOMPLEXQUANTITY('Face',$,(#30),'Layer',$,$);"];
        for (const [source, from, to] of [
            [rows, "'Core',$,#2", "'Face',$,#2"],
            [extraDup, '#34,#33,#32', '#34,#33,#32,#37'],
            [rows, "'Layer'", "'Other'"],
        ] as const) {
            const store = await parse(source.map(row => row.replace(from, to)));
            const [info] = extractAllMaterialsOnDemand(store, 10);
            expect(info.constituents?.[0].thickness).toBeUndefined();
        }
    });
    it('dedupes repeated references to the same Layer complex quantity entity (#13363 merge review round 2 finding 2)', async () => {
        const repeatedInSet = await parse(rows.map(row => row.replace('#34,#33,#32', '#34,#33,#32,#32')));
        const [inSetInfo] = extractAllMaterialsOnDemand(repeatedInSet, 10);
        expect(inSetInfo.constituents?.[0].thickness).toBeCloseTo(0.1, 12);

        const acrossSets = await parse([
            ...rows,
            "#38=IFCELEMENTQUANTITY('0Qty000000000000000038',$,'Qto_Extra',$,$,(#32));",
            "#39=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000039',$,$,$,(#10),#38);",
        ]);
        const [acrossInfo] = extractAllMaterialsOnDemand(acrossSets, 10);
        expect(acrossInfo.constituents?.[0].thickness).toBeCloseTo(0.1, 12);
    });
});
