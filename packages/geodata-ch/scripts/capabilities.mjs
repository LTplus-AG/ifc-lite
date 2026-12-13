/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DOMParser } from '@xmldom/xmldom';

const WMTS_NS = 'http://www.opengis.net/wmts/1.0';
const WMS_NS = 'http://www.opengis.net/wms';
const OWS_NS = 'http://www.opengis.net/ows/1.1';

const children = (el, ns, name) => Array.from(el?.childNodes ?? []).filter((n) => n.nodeType === 1 && n.namespaceURI === ns && n.localName === name);
const texts = (el, ns, name) => children(el, ns, name).map((n) => n.textContent.trim());

/**
 * The layers of a WMS 1.3.0 or WMTS 1.0.0 capabilities document by id, with the formats, tile matrix
 * sets and CRSs each one advertises. Only the service's own hierarchy counts: WMTS `Contents/Layer`,
 * WMS `Capability/Layer` and its nested layers, in the service namespace. WMS layers inherit `<CRS>`
 * from their ancestors (the ch.swisstopo.swissimage group lists none of its own; 2026-12-13). WMS lists
 * some ids twice, and the first copy wins. Throws on XML that does not parse, such as a cut-off
 * document, or on another root element.
 */
export function capabilitiesLayers(xml, type) {
  const root = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(`capabilities XML: ${message}`);
    },
  }).parseFromString(xml, 'text/xml').documentElement;
  const [ns, rootName, holder] = type === 'WMTS' ? [WMTS_NS, 'Capabilities', 'Contents'] : [WMS_NS, 'WMS_Capabilities', 'Capability'];
  if (root?.namespaceURI !== ns || root.localName !== rootName) throw new Error(`capabilities XML: not a ${type} capabilities document`);
  const layers = new Map();
  const visit = (el, inherited) => {
    const crs = new Set([...inherited, ...texts(el, ns, 'CRS')]);
    const id = type === 'WMTS' ? texts(el, OWS_NS, 'Identifier')[0] : texts(el, ns, 'Name')[0];
    if (id !== undefined && !layers.has(id)) {
      const tileMatrixSets = children(el, ns, 'TileMatrixSetLink').flatMap((l) => texts(l, ns, 'TileMatrixSet'));
      layers.set(id, { formats: new Set(texts(el, ns, 'Format')), tileMatrixSets: new Set(tileMatrixSets), crs: type === 'WMS' ? crs : new Set() });
    }
    if (type === 'WMS') for (const child of children(el, ns, 'Layer')) visit(child, crs);
  };
  for (const el of children(children(root, ns, holder)[0], ns, 'Layer')) visit(el, new Set());
  return layers;
}
