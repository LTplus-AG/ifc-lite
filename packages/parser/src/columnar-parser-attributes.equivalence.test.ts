/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { decodeIfcString } from '@ifc-lite/encoding';
import { batchExtractGlobalIdAndName, findQuotedAttrRange } from './columnar-parser-attributes.js';
import { extractRootAttributesFromEntity, getRootAttrIndices } from './columnar-parser-root-attributes.js';
import { EntityExtractor } from './entity-extractor.js';
import type { EntityRef } from './types.js';

function fixture(records: string[]) {
    const encoder = new TextEncoder();
    let byteOffset = 0;
    const refs = records.map((record, i): EntityRef => {
        const match = /^#(\d+)[^=]*=\s*(\w+)/.exec(record);
        if (!match) throw new Error(record);
        const byteLength = encoder.encode(record).length;
        const ref = { expressId: Number(match[1]), type: match[2], byteOffset, byteLength, lineNumber: i + 1 };
        byteOffset += byteLength + 1;
        return ref;
    });
    return { bytes: encoder.encode(records.join('\n')), refs };
}

type Range = [number, number] | null;

// Reference the old whole-column decoding contract, including the NUL
// separator and BOM semantics. Locate each slot independently from the head
// via the existing range API, never the streaming reader's resume position.
function reference(bytes: Uint8Array, refs: EntityRef[]) {
    const decoder = new TextDecoder();
    const extractor = new EntityExtractor(bytes);
    const rows = refs.map(ref => {
        const schema = getRootAttrIndices(ref.type);
        const gid = schema.known ? schema.globalId : 0;
        const name = schema.known ? schema.name : 2;
        const range = (slot: number) => slot < 0 ? null
            : findQuotedAttrRange(bytes, ref.byteOffset, ref.byteLength, slot);
        const g = range(gid);
        const n = range(name);
        const suspect = ((gid >= 0 && !g) || (name >= 0 && !n))
            && decoder.decode(bytes.slice(ref.byteOffset, ref.byteOffset + ref.byteLength)).includes('/*');
        return { ref, gid, name, g, n, suspect };
    });
    function column(ranges: Range[]) {
        const joined: number[] = [];
        for (const range of ranges) {
            if (range) for (let pos = range[0]; pos < range[1]; pos++) joined.push(bytes[pos]);
            joined.push(0);
        }
        return decoder.decode(Uint8Array.from(joined)).split('\0');
    }
    const gids = column(rows.map(row => row.g));
    const names = column(rows.map(row => row.n));
    const result = new Map<number, { globalId: string; name: string | undefined }>();
    rows.forEach(({ ref, n }, i) => {
        result.set(ref.expressId, {
            globalId: gids[i],
            name: n ? decodeIfcString(names[i].replace(/''/g, "'")) : undefined,
        });
    });
    for (const { ref, gid, name, suspect } of rows) {
        if (!suspect) continue;
        const attrs = extractor.extractEntity(ref)?.attributes ?? [];
        const g = attrs[gid];
        const n = attrs[name];
        result.set(ref.expressId, {
            globalId: typeof g === 'string' ? g : '',
            name: typeof n === 'string' ? n : undefined,
        });
    }
    return result;
}

async function compare(records: string[]) {
    const { bytes, refs } = fixture(records);
    const actual = await batchExtractGlobalIdAndName(bytes, refs);
    expect([...actual]).toStrictEqual([...reference(bytes, refs)]);
    return actual;
}

describe('columnar GlobalId and Name equivalence', () => {
    it('preserves raw GlobalId, STEP Name escapes and PAGE quote operands (#7589)', async () => {
        const rows = await compare([
            "#1=IFCWALL('a,''b',(#1,(#2,'x,y')),'John''s Wall');",
            "#2=IFCWALL('x\\X\\F1',$,'Br\\X2\\00FC\\X0\\cke \\X\\F1 \\S\\D');",
            "#3=IFCWALL('a\\S\\',b',#1,'Para \\S\\' 5');",
            "#4=IFCWALL('id',$,'\\X4\\0001D11E\\X0\\ C:\\\\tmp');",
            "#5=IFCWALL('id',$,'\\X2\\D800\\X0\\ \\X\\ZZ \\X2\\00E4');",
            "#6=IFCWALL('é',$,'北 façade 🧱');",
            "#7=IFCWALL('id',$,'''');",
            "#8=IFCWALL('id',$,'unterminated",
        ]);
        expect([...rows.values()]).toStrictEqual([
            { globalId: "a,''b", name: "John's Wall" },
            { globalId: 'x\\X\\F1', name: 'Brücke ñ Ä' },
            { globalId: "a\\S\\',b", name: 'Para § 5' },
            { globalId: 'id', name: '𝄞 C:\\tmp' },
            { globalId: 'id', name: '� \\X\\ZZ \\X2\\00E4' },
            { globalId: 'é', name: '北 façade 🧱' },
            { globalId: 'id', name: "'" },
            { globalId: 'id', name: 'unterminated' },
        ]);
    });

    it('keeps schema positions, wrapped attributes and empty vs absent slots (#4930, #7276)', async () => {
        const rows = await compare([
            "#1 /* ( */ = IFCWALL(\f\v'guid',\n#2,\r\n\t 'a,(b)\nc','Description','Type',$,$,'Tag',$);",
            "#2=IFCWALL('',$,'');", "#3=IFCWALL($,$,$);", "#4=IFCWALL(*,$,*);",
            "#5=IFCWALL('short');", "#6=IFCMATERIAL('Stone','Description','Category');",
            "#7=IFCMATERIALLAYER(#1,0.2,.F.,'Layer',$,$,0);",
            "#8=IFCVENDORROOT('vendor',($,(#1,#2)),'Custom');",
            "#9=IFCCARTESIANPOINT((0.,1.,2.));", "#10=IFCWALL;",
        ]);
        expect([...rows.values()].map(r => [r.globalId, r.name])).toStrictEqual([
            ['guid', 'a,(b)\nc'], ['', ''], ['', undefined], ['', undefined], ['short', undefined],
            ['', 'Stone'], ['', 'Layer'], ['vendor', 'Custom'], ['', undefined], ['', undefined],
        ]);
    });

    it('replays only comment misses after plain duplicates and preserves insertion order (#13685)', async () => {
        const rows = await compare([
            "#7=IFCWALL(/* note */'early',$,'first');",
            "#2=IFCWALL('literal',$,'/* text, ( */');",
            "#7=IFCWALL('later',$,/* ( , ' */'Recovered''s');",
            "#7=IFCWALL('plain',$,'last');",
            "#3=IFCWALL(/* note */'a''b',$,'');",
            "#4=IFCWALL('z',/* , */#3,'after comment');",
        ]);
        expect([...rows.keys()]).toEqual([7, 2, 3, 4]);
        expect(rows.get(7)).toEqual({ globalId: 'later', name: "Recovered's" });
        expect(rows.get(2)?.name).toBe('/* text, ( */');
        expect(rows.get(3)).toEqual({ globalId: "a'b", name: '' });
        expect(rows.get(4)?.name).toBe('after comment');
    });

    it('leaves Description, ObjectType and Tag available to full extraction', async () => {
        const { bytes, refs } = fixture([
            "#1=IFCWALL('gid',$,'Wall','D''s','T\\X2\\00FC\\X0\\r',$,$,'\\S\\D',$);",
        ]);
        const rows = await batchExtractGlobalIdAndName(bytes, refs);
        const entity = new EntityExtractor(bytes).extractEntity(refs[0]);
        if (!entity) throw new Error('Missing wall');
        expect(extractRootAttributesFromEntity(entity)).toStrictEqual({
            globalId: 'gid', name: 'Wall', description: "D's", objectType: 'Tür', tag: 'Ä',
        });
        expect(rows.get(1)).toStrictEqual({ globalId: 'gid', name: 'Wall' });
    });

    it('preserves whole-column UTF-8 boundaries, including embedded NULs and missing slots', async () => {
        const rows = await compare([
            "#1=IFCWALL('\uFEFFa',$,'\uFEFFx');",
            "#2=IFCWALL('\uFEFFb',$,'\uFEFFy');",
            "#3=IFCWALL('c\0d',$,'before\0after');",
            "#4=IFCWALL($,$,$);",
            "#5=IFCWALL('e',$,'end');",
        ]);
        expect([...rows.values()]).toStrictEqual([
            { globalId: 'a', name: 'x' }, { globalId: '\uFEFFb', name: '\uFEFFy' },
            { globalId: 'c', name: 'before' }, { globalId: 'd', name: undefined },
            { globalId: '', name: '' },
        ]);
    });

    it('handles invalid UTF-8, a nonzero view offset and the bounded ASCII scratch boundary', async () => {
        const { bytes, refs } = fixture([127, 128, 129, 4096].map((n, i) =>
            `#${i + 1}=IFCWALL('gid',$,'${'a'.repeat(n)}');`).concat("#5=IFCWALL('gid',$,'bad!');"));
        bytes[bytes.indexOf(0x21)] = 0xe2;
        const padded = new Uint8Array(bytes.length + 8);
        padded.set(bytes, 4);
        const actual = await batchExtractGlobalIdAndName(padded.subarray(4, 4 + bytes.length), refs);
        expect(actual).toStrictEqual(reference(bytes, refs));
        expect(actual.get(5)?.name).toBe('bad�');
    });

    it('keeps shifted escape sequences and plain names aligned across chunk boundaries', async () => {
        const records = Array.from({ length: 2_100 }, (_, i) =>
            `#${i + 2}=IFCWALL('g${i}',$,'${i % 2 ? "A''B" : 'Wall'} ${i}');`);
        const rows = await compare(["#1=IFCWALL('first',$,'before\0\\S\\D');", ...records]);
        expect(rows.get(2)?.name).toBe('Ä');
        expect(rows.get(2049)?.name).toBe('Wall 2046');
        expect(rows.get(2050)?.name).toBe("A'B 2047");
    });

    it('reads mixed UTF-8 and plain names on shared worker memory (#14546)', async () => {
        const { bytes, refs } = fixture(["#1=IFCWALL('a',$,'Façade');", "#2=IFCWALL('b',$,'Wall');"]);
        const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
        shared.set(bytes);
        expect(await batchExtractGlobalIdAndName(shared, refs)).toStrictEqual(reference(bytes, refs));
    });

    it('matches 10,000 plain rows across yields without per-value byte views', async () => {
        const { bytes, refs } = fixture(Array.from({ length: 10_000 }, (_, i) =>
            `#${i + 1}=IFCWALL('${String(i).padStart(22, '0')}',#42,'Wall ${i}',$,$,$,$,'T',$);`));
        const expected = reference(bytes, refs);
        const views = vi.spyOn(bytes, 'subarray');
        let yields = 0;
        try {
            const rows = await batchExtractGlobalIdAndName(bytes, refs, async () => { yields++; });
            expect(rows.size).toBe(10_000);
            expect([...rows]).toStrictEqual([...expected]);
            expect(yields).toBeGreaterThanOrEqual(5);
            expect(views).not.toHaveBeenCalled();
        } finally {
            views.mockRestore();
        }
    });
});
