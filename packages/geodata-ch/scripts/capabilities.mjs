/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DOMParser } from '@xmldom/xmldom';

const WMTS_NS = 'http://www.opengis.net/wmts/1.0';
const WMS_NS = 'http://www.opengis.net/wms';
const OWS_NS = 'http://www.opengis.net/ows/1.1';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const children = (el, ns, name) => Array.from(el?.childNodes ?? []).filter((n) => n.nodeType === 1 && n.namespaceURI === ns && n.localName === name);
const texts = (el, ns, name) => children(el, ns, name).map((n) => n.textContent.trim());

/** `urn:ogc:def:crs:EPSG::2056` (with or without a version), `http://www.opengis.net/def/crs/EPSG/0/2056` or `EPSG:2056` as `EPSG:2056`. */
const epsg = (name) => name.replace(/^urn:ogc:def:crs:EPSG:(?:[\d.]*:)?|^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\//, 'EPSG:');

/**
 * The layers of a WMS 1.3.0 or WMTS 1.0.0 capabilities document by id. Only the service's own
 * hierarchy counts: WMTS `Contents/Layer`, WMS `Capability/Layer` and its nested layers, in the
 * service namespace. Each layer has its formats (for WMS, the document's GetMap formats), its tile
 * matrix sets with the CRS each supports, its tile URL templates (`{Time}` set to the layer's default),
 * each with its format, and, for WMS, the GetMap online resource and its CRSs: its own and its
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
  // WMS formats and the GetMap URL are the document's, the same for every layer.
  const getMap = type === 'WMS' ? children(children(holder, ns, 'Request')[0], ns, 'GetMap')[0] : undefined;
  const getMapFormats = new Set(texts(getMap, ns, 'Format'));
  const getMapUrl = ['DCPType', 'HTTP', 'Get', 'OnlineResource'].reduce((el, name) => children(el, ns, name)[0], getMap)?.getAttributeNS(XLINK_NS, 'href') ?? null;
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
        formats: type === 'WMTS' ? new Set(texts(el, ns, 'Format')) : getMapFormats,
        tileMatrixSets: new Map(sets.map((t) => [t, new Set(setCrs.get(t) ?? [])])),
        tileTemplates: new Map(tiles.map((r) => {
          const template = r.getAttribute('template');
          return [timeDefault ? template.replaceAll('{Time}', timeDefault) : template, r.getAttribute('format')];
        })),
        crs,
        getMapUrl,
      });
    }
    // WMTS layers do not nest; WMS layers do, and inherit CRSs.
    if (type === 'WMS') for (const child of children(el, ns, 'Layer')) visit(child, crs);
  };
  for (const el of children(holder, ns, 'Layer')) visit(el, new Set());
  return layers;
}

/**
 * What a map layer descriptor's service gets wrong against the layer `found` in its capabilities
 * document, as messages; empty when it matches. A WMS URL must be the GetMap online resource, or
 * that resource without its language path: geo.admin.ch answers with `/de/?` (2026-12-13).
 */
export function serviceProblems(id, s, found) {
  if (found === undefined) return [`${s.type} ${id}: not in capabilities`];
  const problems = [];
  if (!found.formats.has(s.format)) problems.push(`${id}: no ${s.type} format ${s.format}`);
  if (s.type === 'WMTS') {
    const setCrs = found.tileMatrixSets.get(s.tileMatrixSet);
    if (!setCrs) problems.push(`${id}: no tile matrix set ${s.tileMatrixSet}`);
    else if (!setCrs.has(s.crs)) problems.push(`${id}: tile matrix set ${s.tileMatrixSet} is not in ${s.crs}`);
    const given = found.tileTemplates.get(s.urlTemplate);
    if (given === undefined) problems.push(`${id}: tile URL ${s.urlTemplate} is not one the document gives`);
    else if (given !== s.format) problems.push(`${id}: tile URL ${s.urlTemplate} serves ${given}, not ${s.format}`);
  } else {
    const missing = s.crs.filter((c) => !found.crs.has(c));
    if (missing.length > 0) problems.push(`${id}: WMS lacks ${missing.join(', ')}`);
    const url = found.getMapUrl;
    if (url === null) problems.push(`${id}: the document gives no GetMap HTTP GET online resource`);
    else if (url !== s.url && !(s.url.endsWith('/') && url.startsWith(s.url) && /^[a-z]{2}\/\?$/.test(url.slice(s.url.length)))) {
      problems.push(`${id}: WMS URL ${s.url} is not the GetMap online resource ${url}`);
    }
  }
  return problems;
}
