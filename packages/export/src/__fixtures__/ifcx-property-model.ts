/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A STEP file with one wall and chosen properties, and its IFCX export as the tests of #14990 read it. */

import type { Property } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractPropertiesOnDemand, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter, type Ifc5ExportOptions } from '../ifc5-exporter.js';

export const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
export const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
export const readIfcx = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytesOf(text)), bytesOf(text));

export const MM = '#90=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);';
export const SET = 'Pset_Mine';

/** One wall with the given properties, `[name, rest of the record]`, in a file with the given units. */
export async function model(properties: ReadonlyArray<readonly [string, string]>, units = MM, more = '', change = (text: string): string => text): Promise<IfcDataStore> {
  const records = properties.map(([name, rest], i) => `#${100 + i}=${rest.replace('(', `('${name}',$,`)};`);
  return new IfcParser().parseColumnar(bytesOf(change(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#3=IFCUNITASSIGNMENT((${[...units.matchAll(/^(#9\d)=/gm)].map(([, id]) => id)}));
${units}
${more}
#20=IFCWALL('${guid(20)}',$,'wall',$,$,$,$,$,$);
${records.join('\n')}
#40=IFCPROPERTYSET('${guid(40)}',$,'${SET}',$,(${properties.map((_, i) => `#${100 + i}`)}));
#41=IFCRELDEFINESBYPROPERTIES('${guid(41)}',$,$,$,(#20),#40);
ENDSEC;
END-ISO-10303-21;`)));
}
export const single = (value: string, unit = '$'): string => `IFCPROPERTYSINGLEVALUE(${value},${unit})`;

export function exported(store: IfcDataStore, options: Partial<Ifc5ExportOptions> = {}, view?: MutablePropertyView) {
  const result = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, onlyKnownProperties: false, ...options });
  const wall = (JSON.parse(result.content) as { data: Array<{ attributes?: Record<string, unknown> }> }).data
    .find(({ attributes }) => (attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code === 'IfcWall')!.attributes!;
  return {
    ...result, wall,
    typed: (name: string): unknown => wall[`bsi::ifc::v5a::${SET}::${name}`],
    flat: (name: string): unknown => wall[`bsi::ifc::prop::${name}`],
    leftOut: result.stats.propertiesLeftOut.map(({ propertyName, reason }) => [propertyName, reason]),
  };
}
export function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties ?? null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return view;
}
export async function reread(content: string): Promise<Map<string, Property>> {
  const store = await readIfcx(content);
  const id = Array.from(store.entities.expressId).find((entity) => store.entities.getName(entity) === 'wall')!;
  return new Map(store.properties!.getForEntity(id).flatMap(({ properties }) => properties).map((property) => [property.name, property]));
}
