/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export interface CapabilitiesLayer {
  /** WMTS: the layer's own formats. WMS: the document's GetMap formats, shared by every layer. */
  formats: ReadonlySet<string>;
  /** Each linked tile matrix set with the CRSs it supports. */
  tileMatrixSets: Map<string, Set<string>>;
  /** Each tile URL template, with `{Time}` set to the layer's default when it has one, and the format it serves. */
  tileTemplates: Map<string, string | null>;
  crs: Set<string>;
  /** The WMS GetMap HTTP GET online resource; null for WMTS or when the document gives none. */
  getMapUrl: string | null;
}

export function capabilitiesLayers(xml: string, type: 'WMS' | 'WMTS'): Map<string, CapabilitiesLayer>;

export function serviceProblems(id: string, service: import('../src/contracts.js').MapServiceDescriptor, found: CapabilitiesLayer | undefined): string[];
