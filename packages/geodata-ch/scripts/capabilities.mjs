/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DOMParser } from '@xmldom/xmldom';

/**
 * The layers of a WMS 1.3.0 or WMTS 1.0.0 capabilities document by id, with the formats, tile matrix
 * sets and CRSs each one advertises. WMS layers inherit `<CRS>` from their ancestors (the
 * ch.swisstopo.swissimage group lists none of its own; 2026-12-13). WMS lists some ids twice, and the
 * first copy wins. Throws on XML that does not parse, such as a cut-off document.
 */
export function capabilitiesLayers(xml, type) {
  const doc = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(`capabilities XML: ${message}`);
    },
  }).parseFromString(xml, 'text/xml');
  const children = (el, name) => Array.from(el.childNodes).filter((n) => n.nodeType === 1 && n.localName === name);
  const texts = (el, name) => children(el, name).map((n) => n.textContent.trim());
  const layers = new Map();
  for (const el of Array.from(doc.getElementsByTagNameNS('*', 'Layer'))) {
    const id = texts(el, type === 'WMTS' ? 'Identifier' : 'Name')[0];
    if (id === undefined || layers.has(id)) continue;
    const crs = new Set();
    for (let a = el; type === 'WMS' && a?.localName === 'Layer'; a = a.parentNode) for (const c of texts(a, 'CRS')) crs.add(c);
    layers.set(id, {
      formats: new Set(texts(el, 'Format')),
      tileMatrixSets: new Set(children(el, 'TileMatrixSetLink').flatMap((l) => texts(l, 'TileMatrixSet'))),
      crs,
    });
  }
  return layers;
}
