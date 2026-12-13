/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { capabilitiesLayers } from '../scripts/capabilities.mjs';

const wmts = (contents: string) =>
  `<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1"><Contents>${contents}</Contents></Capabilities>`;
const wmtsLayer = (id: string, inner = '<Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>2056_26</TileMatrixSet></TileMatrixSetLink>') =>
  `<Layer><ows:Identifier>${id}</ows:Identifier><Style><ows:Identifier>default</ows:Identifier></Style>${inner}</Layer>`;

describe('capabilitiesLayers (live-smoke descriptor check)', () => {
  it('reads a WMTS layer by its own identifier, not its style', () => {
    const a = capabilitiesLayers(wmts(wmtsLayer('a')), 'WMTS').get('a');
    expect([[...a!.formats], [...a!.tileMatrixSets]]).toEqual([['image/png'], ['2056_26']]);
  });

  it('ignores a layer that is commented out', () => {
    const layers = capabilitiesLayers(wmts(`<!-- ${wmtsLayer('hail10')} -->${wmtsLayer('other')}`), 'WMTS');
    expect([...layers.keys()]).toEqual(['other']);
  });

  it('ignores a format or tile matrix set that only appears in a comment', () => {
    const inner = '<!-- <Format>image/png</Format> --><Format>image/jpeg</Format><TileMatrixSetLink><!-- <TileMatrixSet>2056_26</TileMatrixSet> --><TileMatrixSet>2056_27</TileMatrixSet></TileMatrixSetLink>';
    const a = capabilitiesLayers(wmts(wmtsLayer('a', inner)), 'WMTS').get('a');
    expect([[...a!.formats], [...a!.tileMatrixSets]]).toEqual([['image/jpeg'], ['2056_27']]);
  });

  it('gives a WMS layer the CRSs of its ancestors but not of a sibling group', () => {
    const xml = `<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Capability><Layer><CRS>EPSG:2056</CRS>
      <Layer><Name>group</Name><CRS>EPSG:21781</CRS><Layer><Name>child</Name></Layer></Layer>
      <Layer><Name>sibling</Name><CRS>EPSG:3857</CRS></Layer>
      <!-- <Layer><Name>child</Name><CRS>EPSG:4326</CRS></Layer> -->
    </Layer></Capability></WMS_Capabilities>`;
    const layers = capabilitiesLayers(xml, 'WMS');
    expect([...layers.get('child')!.crs].sort()).toEqual(['EPSG:2056', 'EPSG:21781']);
    expect([...layers.get('sibling')!.crs].sort()).toEqual(['EPSG:2056', 'EPSG:3857']);
  });

  it('keeps the first copy of an id the WMS lists twice', () => {
    const xml = `<WMS_Capabilities><Capability><Layer><Layer><Name>a</Name><CRS>EPSG:2056</CRS></Layer><Layer><Name>a</Name><CRS>EPSG:3857</CRS></Layer></Layer></Capability></WMS_Capabilities>`;
    expect([...capabilitiesLayers(xml, 'WMS').get('a')!.crs]).toEqual(['EPSG:2056']);
  });

  it('throws on a document cut off mid-layer or after its last layer', () => {
    const full = wmts(wmtsLayer('a'));
    expect(() => capabilitiesLayers(full.slice(0, full.indexOf('</Layer>') - 5), 'WMTS')).toThrow(/capabilities XML/);
    expect(() => capabilitiesLayers(full.slice(0, full.lastIndexOf('</Layer>') + 8), 'WMTS')).toThrow(/capabilities XML/);
  });
});
