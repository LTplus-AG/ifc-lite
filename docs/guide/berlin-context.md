# Berlin city context

The Berlin provider supplies official LoD2 buildings, DGM1 terrain and
municipal streetscape layers for bounded project areas across Berlin. See
[Site Context](site-context.md) for loading regional layers in the viewer.

For buildings and terrain, supply an EPSG:25833 rectangle up to 1 km per side
and a compatible IFC vertical reference for placement. Streetscape requests
take a WGS84 rectangle up to 500 m per side. The buildings and terrain layers
retain native east, north and DHHN2016 normal-height coordinates. This data
supports contextual placement; a survey or independent model control is still
needed for project certification.

## Sources and rights

| Layer | Official sources | Delivery |
| --- | --- | --- |
| Buildings (LoD2) | [Berlin LoD2 dataset](https://gdi.berlin.de/geonetwork/srv/api/records/8a7ea996-7955-4fbb-8980-7be09be6f193), [ATOM tile inventory](https://gdi.berlin.de/data/a_lod2/atom/0.atom) | 1 km CityGML 1.0 ZIPs (`urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH`). |
| Terrain (DGM1) | [Berlin DGM1 dataset](https://gdi.berlin.de/geonetwork/srv/api/records/f0e8ff09-2887-3446-9c53-81dbc45af03c), [INSPIRE elevation dataset](https://gdi.berlin.de/geonetwork/srv/api/records/b164e437-8801-4f61-a257-d8c84e1335cd), [Berlin survey specifications](https://www.berlin.de/sen/stadt/stadtdaten/geoinformation/landesvermessung/geotopographie-atkis/dgm-digitale-gelaendemodelle/) | WCS 2.0.1 on `/services/wms/el_dgm`, with a live [ATOM tile inventory](https://gdi.berlin.de/data/dgm1/atom/0.atom) fallback (2 km XYZ ZIPs). |
| Streetscape | [Detailnetz WFS](https://www.geoportal.de/info/cf374cd3-d0b8-3e6a-92c3-75e18dd595a1) (roads, bridge traces), [ALKIS WFS](https://www.distributions.informationgrid.eu/trefferanzeige?docuuid=66e083ae-2564-3b82-9f77-0c770703f109&inspire=inspire_true&type=service) (water polygons), [Baumbestand Berlin](https://daten.berlin.de/datensaetze?tags=GRIS) (street trees) | Live WFS (CRS84 longitude/latitude; bridge traces are horizontal lines with no deck elevation). |

All layers publish under
[Datenlizenz Deutschland – Zero – Version 2.0](https://www.govdata.de/dl-de/zero-2-0),
which allows display, analysis, export, offline use and caching. A building or
terrain snapshot fixes its payload and records the source credit, licence link,
acquisition route and contributing tiles. Source URLs can return different
revisions. The adapter keeps no persistent archive cache. WCS and ATOM results
may differ, so fallback loads the whole terrain grid from ATOM to avoid mixing
vintages.

## Coverage and limits

- **Buildings**: retains whole building members intersecting the area of
  interest rather than cutting meshes at the boundary. Missing, invalid or
  budget-limited tiles produce partial coverage rather than failing the whole
  request.
- **Terrain**: requests the native 1 m WCS lattice (sampled to at most 201
  positions per side on larger areas), carries the source mask and omits
  triangles touching missing samples.
- <a id="municipal-streetscape-inputs"></a>**Streetscape** — `readBerlinStreetscape` requests only the selected layers. A failed layer leaves successful layers available. Each feature retains its source ID. Split bridge traces include a stable segment index in their IDs.

## Maintainer qualification notes

<a id="placement-controls"></a><a id="live-qualification"></a>SAPOS placement
controls, internal transfer and decode budgets, historical live qualification
runs and the `live-smoke-berlin.mjs` smoke harness live in
[Berlin city context qualification](../contributing/berlin-context-qualification.md).
