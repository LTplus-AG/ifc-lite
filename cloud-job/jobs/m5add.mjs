// Adds the shared cases of the review fixes; argv: file [base64 of the gzipped {name: expected}]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const F = process.argv[2], raw = readFileSync(F, 'utf8'), d = JSON.parse(raw);
const swap = (from, a, b) => { const out = d.sources[from].map((l) => l.replace(a, b)); if (out.join() === d.sources[from].join()) throw new Error(`${from}: ${a} not found`); return out; };
d.sources['georeferenced-unlinked'] = swap('georeferenced', 'IFCMAPCONVERSION(#12,#48,', 'IFCMAPCONVERSION(#12,$,');
d.sources['georeferenced-unlinked-two-crs'] = swap('georeferenced-two-crs', 'IFCMAPCONVERSION(#12,#48,', 'IFCMAPCONVERSION(#12,$,');
d.sources['georef-epsets-commented'] = swap('georef-epsets', '(#40,#41,', '(#40,/* was #999, #13 */#41,');
d.sources['georef-epsets-listed'] = swap('georef-epsets', "#40=IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(2600000000.),$);", "#40=IFCPROPERTYLISTVALUE('Eastings','measured',(IFCLENGTHMEASURE(2600000000.),IFCLENGTHMEASURE(2600000001.)),$);");
const log = (georefMutations) => ({ modelId: 'model', mutations: [], exportedAt: 0, georefMutations });
const epsets = d.cases.find((c) => c.name === 'georef-epsets-take-the-records').log.georefMutations;
const put = (list, after, c) => list.splice(list.findIndex((x) => x.name === after) + 1, 0, c);
put(d.cases, 'georef-epsets-edited-in-the-session', { name: 'georef-epsets-listed-value-stays', why: '#14603: Eastings is an IfcPropertyListValue, which holds more than the one value a rewrite writes: all georeferencing sets stay as they are.', source: 'georef-epsets-listed', schema: 'IFC4', log: log(epsets), expected: [] });
put(d.cases, 'georef-epsets-edited-in-the-session', { name: 'georef-epsets-comment-is-no-member', why: '#14603: a #id inside a comment of HasProperties is no property: the rewritten set does not list it.', source: 'georef-epsets-commented', schema: 'IFC4', log: log(epsets), expected: [] });
put(d.cases, 'georef-edit-goes-to-the-edited-target-crs', { name: 'georef-edit-links-the-only-crs', why: '#14602: the map conversion has no TargetCRS and the file has one IfcProjectedCRS: the edit changes that one and the conversion takes it.', source: 'georeferenced-unlinked', log: log({ projectedCRS: { name: 'EPSG:21781' } }), expected: [] });
put(d.refusedByBothCases, 'georef-crs-edit-beside-a-geographic-target-and-an-unrelated-crs', { name: 'georef-crs-edit-without-a-target-among-several-crs', why: '#14602: the map conversion has no TargetCRS and the file has two IfcProjectedCRS: which one the edit is about would be a guess.', source: 'georeferenced-unlinked-two-crs', log: log({ projectedCRS: { verticalDatum: 'EPSG:5728' } }), error: "references no coordinate reference system that exists, and the file has several IfcProjectedCRS, so it is not known which one is meant. Nothing was written." });
if (process.argv[3]) for (const [name, expected] of Object.entries(JSON.parse(gunzipSync(Buffer.from(process.argv[3], 'base64'))))) d.cases.find((c) => c.name === name).expected = expected;
writeFileSync(F, JSON.stringify(d, null, 1) + (raw.endsWith('\n') ? '\n' : ''));
