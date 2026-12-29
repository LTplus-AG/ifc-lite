/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Official aerial images that anyone may use, also commercially, and that a browser may read directly.
 *
 * Every record states where its licence and credit were read, and when. A service belongs here only
 * when both are stated by its provider. Looked at on 2026-12-22 and left out: Helsinki (CC BY 4.0, but
 * the credit it prescribes names a download from Helsinki Region Infoshare, which this is not),
 * England (Environment Agency, Open Government Licence: files to download, no image service) and
 * Alaska (see the USGS record). Switzerland has its own path, `site-context-imagery.ts`.
 */

import type { Attribution } from '@ifc-lite/geodata-ch';
import type { TerrainImageryDrape } from './drape-state.js';
import type { OFFICIAL_IMAGERY_AREAS } from './official-imagery-areas.js';

export interface OfficialImagerySource {
  area: keyof typeof OFFICIAL_IMAGERY_AREAS;
  /**
   * `{z}`, `{x}`, `{y}` address one tile of the Web Mercator grid. With `{bbox}`, `{width}` and
   * `{height}` it is a WMS, which draws the whole tile range as one image.
   */
  url: string;
  /** The sharpest level the service answers. */
  maxZoom: number;
  /** `text` is the provider's own credit line, never translated or shortened. */
  attribution: Attribution;
  /** Where the credit links to. */
  creditUrl: string;
  /** The provider's page (or service description) that states licence and credit, and what it says. */
  statedAt: string;
  quote: string;
}

const READ_ON = '2026-12-22';
const CC_BY_4 = { licence: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/', restrictions: [], termsVerifiedOn: READ_ON };

/** A place without images answers HTTP 404, plain white or plain black; `officialAerialImages.ts` recognises all three. */
export const OFFICIAL_IMAGERY: readonly OfficialImagerySource[] = [
  {
    area: 'netherlands',
    url: 'https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg',
    maxZoom: 21, // 8 cm. White outside the country, with HTTP 200.
    attribution: { datasetId: 'pdok-luchtfoto-ortho-hr', text: 'Beeldmateriaal.nl', ...CC_BY_4 },
    creditUrl: 'https://www.beeldmateriaal.nl',
    statedAt: 'https://www.nationaalgeoregister.nl/geonetwork/srv/api/records/bc9b2d88-9d6b-46c9-ad0e-23f0b7da657c',
    quote: 'Naamsvermelding verplicht, Beeldmateriaal.nl (link to creativecommons.org/licenses/by/4.0)',
  },
  {
    area: 'austria',
    url: 'https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg',
    maxZoom: 20, // HTTP 404 outside the country, white in tiles on the border.
    attribution: { datasetId: 'basemap-at-orthofoto', text: 'Data source: basemap.at', ...CC_BY_4 },
    creditUrl: 'https://basemap.at',
    statedAt: 'https://basemap.at/en/',
    quote: 'According to the Open Government Data License Austria, CC-BY 4.0, basemap.at can be used for any purpose, even commercially. Naming has to be performed in the following way: "Data source: basemap.at" including the hyperlink to basemap.at',
  },
  {
    area: 'france',
    url: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
    maxZoom: 19, // BD ORTHO, 20 cm. HTTP 404 outside the country, white in tiles on the border.
    attribution: {
      datasetId: 'ign-bd-ortho', text: 'Institut national de l\'information géographique et forestière (IGN)', licence: 'Licence Ouverte (Etalab)',
      termsUrl: 'https://www.data.gouv.fr/pages/legal/licences/etalab-2-0', restrictions: [], termsVerifiedOn: READ_ON,
    },
    // The licence asks for the provider's name with either the date of the data or a link to it: the images of one place carry no date.
    creditUrl: 'https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_BD-ORTHO',
    statedAt: 'https://data.geopf.fr/csw?REQUEST=GetRecordById&SERVICE=CSW&VERSION=2.0.2&OUTPUTSCHEMA=http://standards.iso.org/iso/19115/-3/mdb/2.0&elementSetName=full&ID=IGNF_BD-ORTHO',
    quote: 'Licence Ouverte / Open License (compatible ODC-BY, CC-BY 2.0). Credit from https://data.geopf.fr/tms/1.0.0/ORTHOIMAGERY.ORTHOPHOTOS: <Attribution><Title>Institut national de l\'information géographique et forestière',
  },
  {
    area: 'spain',
    url: 'https://www.ign.es/wmts/pnoa-ma?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=OI.OrthoimageCoverage&STYLE=default&FORMAT=image/jpeg&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
    maxZoom: 20, // Blurred or single-colour images outside the country, black in Gibraltar, all with HTTP 200.
    attribution: { datasetId: 'pnoa-ma', text: 'CC BY 4.0 scne.es', ...CC_BY_4 },
    creditUrl: 'https://www.scne.es/',
    statedAt: 'https://www.ign.es/wmts/pnoa-ma?request=GetCapabilities&service=WMTS',
    quote: '<ows:AccessConstraints>CC BY 4.0 scne.es</ows:AccessConstraints>. That this text is the credit for a service: https://www.ign.es/resources/licencia/Condiciones_licenciaUso_IGN.pdf',
  },
  {
    area: 'berlin',
    url: 'https://gdi.berlin.de/services/wms/truedop_2026?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=truedop_2026&STYLES=&CRS=EPSG:3857&BBOX={bbox}&WIDTH={width}&HEIGHT={height}&FORMAT=image/jpeg',
    maxZoom: 19, // 20 cm. White outside the city.
    attribution: {
      datasetId: 'berlin-truedop-2026', text: 'Geoportal Berlin, Digitale farbige TrueOrthophotos 2026 (DOP20RGBI)', licence: 'dl-de/zero-2-0',
      termsUrl: 'https://www.govdata.de/dl-de/zero-2-0', restrictions: [], termsVerifiedOn: READ_ON,
    },
    // This licence asks for no credit; the provider and the title of the data are named all the same.
    creditUrl: 'https://www.berlin.de/sen/stadt/stadtdaten/geoinformation/',
    statedAt: 'https://gdi.berlin.de/services/wms/truedop_2026?request=GetCapabilities&service=WMS',
    quote: 'Für die Nutzung der Daten ist die Datenlizenz Deutschland - Zero - Version 2.0 anzuwenden.',
  },
  {
    area: 'usa',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 16, // About 2 m. HTTP 404 beyond that level and outside the country.
    attribution: {
      datasetId: 'usgs-imagery-only', text: 'Map services and data available from U.S. Geological Survey, National Geospatial Program.', licence: 'Public domain',
      termsUrl: 'https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map', restrictions: [], termsVerifiedOn: READ_ON,
    },
    creditUrl: 'https://www.usgs.gov/programs/national-geospatial-program',
    // Without Alaska: the service description names licence restrictions on the images there.
    statedAt: 'https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map',
    quote: 'Map services and data downloaded from The National Map are free and in the public domain. There are no restrictions; however, we request that the following acknowledgment statement of the originating agency be included',
  },
];

/** The source whose credit line this is, for its links. */
export function officialImageryByCredit(text: string): OfficialImagerySource | undefined {
  return OFFICIAL_IMAGERY.find(source => source.attribution.text === text);
}

/**
 * Whether a terrain was given an image of the user's own, which no official one replaces. The record
 * of an official one stays when its style or a change of the ground takes it off, and may be renewed.
 */
export function hasOwnImage(drape: Pick<TerrainImageryDrape, 'sourceName'> | undefined): boolean {
  return drape !== undefined && !officialImageryByCredit(drape.sourceName);
}
