/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { capabilitiesLayers, serviceProblems } from '../scripts/capabilities.mjs';
import type { MapServiceDescriptor } from '../src/contracts.js';

const wmts = (contents: string) =>
  `<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1"><Contents>${contents}</Contents></Capabilities>`;
const wmtsLayer = (id: string, inner = '<Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>2056_26</TileMatrixSet></TileMatrixSetLink>') =>
  `<Layer><ows:Identifier>${id}</ows:Identifier><Style><ows:Identifier>default</ows:Identifier></Style>${inner}</Layer>`;

const tile = (t: string, format = 'image/png') => `<ResourceURL format="${format}" resourceType="tile" template="${t}"/>`;
const SET_2056_26 = '<TileMatrixSet><ows:Identifier>2056_26</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG:2056</ows:SupportedCRS></TileMatrixSet>';

describe('capabilitiesLayers (live-smoke descriptor check)', () => {
  it('reads a WMTS layer by its own identifier, not its style', () => {
    const a = capabilitiesLayers(wmts(wmtsLayer('a')), 'WMTS').get('a');
    expect([[...a!.formats], [...a!.tileMatrixSets.keys()]]).toEqual([['image/png'], ['2056_26']]);
  });

  it('ignores a layer that only carries a style identifier', () => {
    const styleOnly = '<Layer><Style><ows:Identifier>nested</ows:Identifier></Style><Format>image/png</Format></Layer>';
    expect([...capabilitiesLayers(wmts(styleOnly + wmtsLayer('a')), 'WMTS').keys()]).toEqual(['a']);
  });

  it('reads only service-namespace layers in the advertised hierarchy', () => {
    // Inside ows:Metadata, or in another namespace, a layer is not served.
    const inMetadata = `<Layer><ows:Identifier>a</ows:Identifier><ows:Metadata>${wmtsLayer('hail10')}</ows:Metadata></Layer>`;
    const foreign = wmtsLayer('hail10').replace('<Layer>', '<ext:Layer xmlns:ext="urn:example">').replace(/<\/Layer>$/, '</ext:Layer>');
    expect([...capabilitiesLayers(wmts(inMetadata + foreign), 'WMTS').keys()]).toEqual(['a']);
    const wmsForeign = `<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Capability><Layer><Name>root</Name><CRS>EPSG:2056</CRS>
      <ext:Layer xmlns:ext="urn:example"><Name>x</Name></ext:Layer><Style><Layer><Name>y</Name></Layer></Style></Layer></Capability></WMS_Capabilities>`;
    expect([...capabilitiesLayers(wmsForeign, 'WMS').keys()]).toEqual(['root']);
  });

  it('throws on a document that is not the expected capabilities', () => {
    // Each root check on its own: the body is valid, so only the root's name or namespace is wrong.
    const contents = `<Contents xmlns="http://www.opengis.net/wmts/1.0">${wmtsLayer('a')}</Contents>`;
    const ows = 'xmlns:ows="http://www.opengis.net/ows/1.1"';
    expect(() => capabilitiesLayers(`<Other xmlns="http://www.opengis.net/wmts/1.0" ${ows}>${contents}</Other>`, 'WMTS')).toThrow(/^not WMTS capabilities: the root is <Other>/);
    // The right name in the wrong namespace, or none.
    expect(() => capabilitiesLayers(`<Capabilities xmlns="urn:example" ${ows}>${contents}</Capabilities>`, 'WMTS')).toThrow(/^not WMTS capabilities: the root is <Capabilities>/);
    const capability = '<Capability xmlns="http://www.opengis.net/wms"><Layer><Name>a</Name></Layer></Capability>';
    expect(() => capabilitiesLayers(`<WMS_Capabilities>${capability}</WMS_Capabilities>`, 'WMS')).toThrow(/^not WMS capabilities: the root is <WMS_Capabilities>/);
    expect(() => capabilitiesLayers('<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Service/></WMS_Capabilities>', 'WMS')).toThrow(/^not WMS capabilities: no <Capability>/);
  });

  it('gives a WMTS layer its tile URL with the default time, and the CRS of its tile matrix sets', () => {
    const links = '<TileMatrixSetLink><TileMatrixSet>2056_26</TileMatrixSet></TileMatrixSetLink><TileMatrixSetLink><TileMatrixSet>3857_18</TileMatrixSet></TileMatrixSetLink>';
    const inner = '<Format>image/png</Format><Dimension><ows:Identifier>Time</ows:Identifier><Default>current</Default></Dimension>' + links
      + tile('https://t/1.0.0/a/default/{Time}/2056/{TileMatrix}/{TileCol}/{TileRow}.png')
      + '<ResourceURL format="image/png" resourceType="tile"/><ResourceURL format="application/xml" resourceType="FeatureInfo" template="https://t/info"/>';
    // No Time default: the template keeps its placeholder.
    const bare = '<Format>image/png</Format><Dimension><ows:Identifier>Time</ows:Identifier><Value>current</Value></Dimension>' + links + tile('https://t/b/{Time}.png', 'image/jpeg');
    // Every {Time} in a template gets the default.
    const twice = inner.replace('{Time}/2056', '{Time}/{Time}');
    const sets = SET_2056_26
      + '<TileMatrixSet><ows:Identifier>3857_18</ows:Identifier><ows:SupportedCRS>http://www.opengis.net/def/crs/EPSG/0/3857</ows:SupportedCRS></TileMatrixSet>';
    // Some live layers give a JPEG and a PNG template side by side.
    const jpeg = tile('https://t/1.0.0/a/default/{Time}/2056/{TileMatrix}/{TileCol}/{TileRow}.jpeg', 'image/jpeg');
    const layers = capabilitiesLayers(wmts(wmtsLayer('a', inner + jpeg) + wmtsLayer('b', bare) + sets), 'WMTS');
    const a = layers.get('a')!;
    // Each template keeps the format its ResourceURL names.
    expect([...a.tileTemplates]).toEqual([
      ['https://t/1.0.0/a/default/current/2056/{TileMatrix}/{TileCol}/{TileRow}.png', 'image/png'],
      ['https://t/1.0.0/a/default/current/2056/{TileMatrix}/{TileCol}/{TileRow}.jpeg', 'image/jpeg'],
    ]);
    expect([...a.tileMatrixSets].map(([t, c]) => [t, [...c]])).toEqual([['2056_26', ['EPSG:2056']], ['3857_18', ['EPSG:3857']]]);
    expect([...layers.get('b')!.tileTemplates]).toEqual([['https://t/b/{Time}.png', 'image/jpeg']]);
    expect([...capabilitiesLayers(wmts(wmtsLayer('c', twice)), 'WMTS').get('c')!.tileTemplates.keys()]).toEqual(['https://t/1.0.0/a/default/current/current/{TileMatrix}/{TileCol}/{TileRow}.png']);
  });

  it('does not read a WMTS layer nested in another as served', () => {
    const nested = `<Layer><ows:Identifier>a</ows:Identifier>${wmtsLayer('hail10')}</Layer>`;
    expect([...capabilitiesLayers(wmts(nested), 'WMTS').keys()]).toEqual(['a']);
  });

  it('ignores a layer that is commented out', () => {
    const layers = capabilitiesLayers(wmts(`<!-- ${wmtsLayer('hail10')} -->${wmtsLayer('other')}`), 'WMTS');
    expect([...layers.keys()]).toEqual(['other']);
  });

  it('ignores a format or tile matrix set that only appears in a comment', () => {
    const inner = '<!-- <Format>image/png</Format> --><Format>image/jpeg</Format><TileMatrixSetLink><!-- <TileMatrixSet>2056_26</TileMatrixSet> --><TileMatrixSet>2056_27</TileMatrixSet></TileMatrixSetLink>';
    const a = capabilitiesLayers(wmts(wmtsLayer('a', inner)), 'WMTS').get('a');
    expect([[...a!.formats], [...a!.tileMatrixSets.keys()]]).toEqual([['image/jpeg'], ['2056_27']]);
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
    const xml = `<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Capability><Layer><Layer><Name>a</Name><CRS>EPSG:2056</CRS></Layer><Layer><Name>a</Name><CRS>EPSG:3857</CRS></Layer></Layer></Capability></WMS_Capabilities>`;
    expect([...capabilitiesLayers(xml, 'WMS').get('a')!.crs]).toEqual(['EPSG:2056']);
  });

  it('throws on a document cut off mid-layer or after its last layer', () => {
    const full = wmts(wmtsLayer('a'));
    expect(() => capabilitiesLayers(full.slice(0, full.indexOf('</Layer>') - 5), 'WMTS')).toThrow(/capabilities XML: /);
    expect(() => capabilitiesLayers(full.slice(0, full.lastIndexOf('</Layer>') + 8), 'WMTS')).toThrow(/capabilities XML: /);
  });

  // geo.admin.ch lists the GetMap formats and URL once for the whole document (2026-12-13).
  const wmsDoc = `<WMS_Capabilities xmlns="http://www.opengis.net/wms" xmlns:xlink="http://www.w3.org/1999/xlink"><Capability>
    <Request><GetMap><Format>image/jpeg</Format><DCPType><HTTP><Get><OnlineResource xlink:href="https://w.example/de/?"/></Get>
      <Post><OnlineResource xlink:href="https://post.example/"/></Post></HTTP></DCPType></GetMap>
      <GetFeatureInfo><Format>image/png</Format></GetFeatureInfo></Request>
    <Layer><Name>a</Name><CRS>EPSG:2056</CRS></Layer></Capability></WMS_Capabilities>`;

  it('gives a WMS layer the GetMap formats and the GetMap HTTP GET URL', () => {
    const a = capabilitiesLayers(wmsDoc, 'WMS').get('a')!;
    expect([[...a.formats], a.getMapUrl]).toEqual([['image/jpeg'], 'https://w.example/de/?']);
  });

  it('checks a WMS descriptor\'s format, CRS and URL against the document', () => {
    const found = capabilitiesLayers(wmsDoc, 'WMS').get('a');
    const wms: MapServiceDescriptor = { type: 'WMS', url: 'https://w.example/', version: '1.3.0', layers: 'a', crs: ['EPSG:2056'], format: 'image/jpeg', capabilitiesUrl: 'https://w.example/caps' };
    expect(serviceProblems('a', wms, found)).toEqual([]);
    expect(serviceProblems('a', { ...wms, url: 'https://w.example/de/?' }, found)).toEqual([]);
    expect(serviceProblems('a', { ...wms, format: 'image/png' }, found)).toEqual(['a: no WMS format image/png']);
    expect(serviceProblems('a', { ...wms, crs: ['EPSG:2056', 'EPSG:3857'] }, found)).toEqual(['a: WMS lacks EPSG:3857']);
    // Another host, the POST URL, or a prefix that is not a whole path segment.
    for (const url of ['https://other.example/', 'https://post.example/', 'https://w.example/d']) {
      expect(serviceProblems('a', { ...wms, url }, found)).toEqual([`a: WMS URL ${url} is not the GetMap online resource https://w.example/de/?`]);
    }
    // A resource deeper than a language segment, or with a query of its own, is not the descriptor's.
    for (const resource of ['https://w.example/v2/ows?map=x&', 'https://w.example/v2/de/?']) {
      const moved = capabilitiesLayers(wmsDoc.replace('https://w.example/de/?', resource), 'WMS').get('a');
      expect(serviceProblems('a', wms, moved)).toEqual([`a: WMS URL https://w.example/ is not the GetMap online resource ${resource}`]);
    }
    const noGet = capabilitiesLayers(wmsDoc.replace(/<Get>.*<\/Get>/, ''), 'WMS').get('a');
    expect(serviceProblems('a', wms, noGet)).toEqual(['a: the document gives no GetMap HTTP GET online resource']);
    expect(serviceProblems('b', wms, undefined)).toEqual(['WMS b: not in capabilities']);
  });

  it('checks a WMTS descriptor\'s format, tile matrix set, CRS and tile URL against the document', () => {
    const inner = '<Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>2056_26</TileMatrixSet></TileMatrixSetLink>' + tile('https://t/a.png');
    const found = capabilitiesLayers(wmts(wmtsLayer('a', inner) + SET_2056_26), 'WMTS').get('a');
    const tiles: MapServiceDescriptor = { type: 'WMTS', urlTemplate: 'https://t/a.png', tileMatrixSet: '2056_26', crs: 'EPSG:2056', format: 'image/png', capabilitiesUrl: 'https://t/caps' };
    expect(serviceProblems('a', tiles, found)).toEqual([]);
    expect(serviceProblems('a', { ...tiles, format: 'image/jpeg' }, found)).toEqual(['a: no WMTS format image/jpeg', 'a: tile URL https://t/a.png serves image/png, not image/jpeg']);
    expect(serviceProblems('a', { ...tiles, tileMatrixSet: '2056_27' }, found)).toEqual(['a: no tile matrix set 2056_27']);
    expect(serviceProblems('a', { ...tiles, crs: 'EPSG:3857' }, found)).toEqual(['a: tile matrix set 2056_26 is not in EPSG:3857']);
    expect(serviceProblems('a', { ...tiles, urlTemplate: 'https://t/b.png' }, found)).toEqual(['a: tile URL https://t/b.png is not one the document gives']);
  });
});
