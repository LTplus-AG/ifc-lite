/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DOMParser } from '@xmldom/xmldom';

const WMTS_NS = 'http://www.opengis.net/wmts/1.0';
const WMS_NS = 'http://www.opengis.net/wms';
const OWS_NS = 'http://www.opengis.net/ows/1.1';

const children = (el, ns, name) => Array.from(el?.childNodes ?? []).filter((n) => n.nodeType === 1 && n.namespaceURI === ns && n.localName === name);
const texts = (el, ns, name) => children(el, ns, name).map((n) => n.textContent.trim());

/** `urn:ogc:def:crs:EPSG::2056` (with or without a version), `http://www.opengis.net/def/crs/EPSG/0/2056` or `EPSG:2056` as `EPSG:2056`. */
const epsg = (name) => name.replace(/^urn:ogc:def:crs:EPSG:(?:[\d.]*:)?|^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\//, 'EPSG:');

/**
 * The layers of a WMS 1.3.0 or WMTS 1.0.0 capabilities document by id. Only the service's own
 * hierarchy counts: WMTS `Contents/Layer`, WMS `Capability/Layer` and its nested layers, in the
 * service namespace. Each layer has its formats, its tile matrix sets with the CRS each supports, its
 * tile URL templates (`{Time}` set to the layer's default), each with its format, and, for WMS, its CRSs: its own and its
 * ancestors' (the ch.swisstopo.swissimage group lists none of its own; 2026-12-13). WMS lists some
 * ids twice, and the first copy wins. Throws on XML that does not parse, such as a cut-off document,
 * and on a document that is not the expected capabilities.
 */
export function capabilitiesLayers(xml, type) {
  const root = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(`capabilities XML: ${message}`);
    },
  }).parseFromString(xml, 'text/xml').documentElement;
  const [ns, rootName, holderName] = type === 'WMTS' ? [WMTS_NS, 'Capabilities', 'Contents'] : [WMS_NS, 'WMS_Capabilities', 'Capability'];
  if (root?.namespaceURI !== ns || root.localName !== rootName) throw new Error(`not ${type} capabilities: ${root ? `the root is <${root.nodeName}>` : 'no root element'}`);
  const holder = children(root, ns, holderName)[0];
  if (!holder) throw new Error(`not ${type} capabilities: no <${holderName}>`);
  const setCrs = new Map(children(holder, ns, 'TileMatrixSet').map((t) => [texts(t, OWS_NS, 'Identifier')[0], texts(t, OWS_NS, 'SupportedCRS').map(epsg)]));
  const layers = new Map();
  const visit = (el, inherited) => {
    const crs = new Set([...inherited, ...texts(el, ns, 'CRS')]);
    const id = type === 'WMTS' ? texts(el, OWS_NS, 'Identifier')[0] : texts(el, ns, 'Name')[0];
    if (id !== undefined && !layers.has(id)) {
      const sets = children(el, ns, 'TileMatrixSetLink').flatMap((l) => texts(l, ns, 'TileMatrixSet'));
      const time = children(el, ns, 'Dimension').find((d) => texts(d, OWS_NS, 'Identifier')[0] === 'Time');
      const timeDefault = time && texts(time, ns, 'Default')[0];
      const tiles = children(el, ns, 'ResourceURL').filter((r) => r.getAttribute('resourceType') === 'tile' && r.hasAttribute('template'));
      layers.set(id, {
        formats: new Set(texts(el, ns, 'Format')),
        tileMatrixSets: new Map(sets.map((t) => [t, new Set(setCrs.get(t) ?? [])])),
        tileTemplates: new Map(tiles.map((r) => {
          const template = r.getAttribute('template');
          return [timeDefault ? template.replaceAll('{Time}', timeDefault) : template, r.getAttribute('format')];
        })),
        crs,
      });
    }
    // WMTS layers do not nest; WMS layers do, and inherit CRSs.
    if (type === 'WMS') for (const child of children(el, ns, 'Layer')) visit(child, crs);
  };
  for (const el of children(holder, ns, 'Layer')) visit(el, new Set());
  return layers;
}
