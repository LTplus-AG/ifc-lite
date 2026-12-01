---
"@ifc-lite/wasm": minor
---

CityJSON, the GeoParquet footprints and the LandXML terrain export read the EPSG code of an `IfcProjectedCRS` from every place a file states it, not only a `Name` written `EPSG:<code>`. Accepted: `Name` as `EPSG 2056`, `EPSG::2056`, an OGC URN or URL; a bare-number `Name` when `MapProjection` is `EPSG` or `Description` starts with EPSG; `MapProjection 'EPSG'` with the code in `MapZone` (Bentley OpenRoads writes `Name 'NC83'` this way); a UTM zone and hemisphere with a WGS 84, ETRS89 or NAD83 datum; EPSG CRS names such as `ETRS89 / UTM zone 32N`; and the top-level identifier of an IFC4X3 `IfcWellKnownText` (which does not replace a missing `Name`: a CRS without one stays unresolved). A label such as `NC83` alone is not looked up.

A code spelled in `Name` wins over any other place; CityJSON and GeoParquet warn with the other code. Without one, places that state different codes leave the CRS unresolved, with a warning naming both.

Compound OGC URNs in `Name` now give their horizontal component, where the previous reader returned the last, vertical one: `urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728` is EPSG:2056, not 5728, and `urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720` gives no CRS instead of the vertical EPSG:5720, with a warning saying why. A compound URN after text other than an `EPSG:` prefix also gives no CRS (`EPSG: <compound URN>` now resolves to its horizontal code). A URN in `Name` followed by any further text (`urn:ogc:def:crs:EPSG::2056 ex urn:ogc:def:crs:EPSG::21781`) gives no CRS, where the previous reader took the last colon-separated number. Every other `Name` form CityJSON and GeoParquet resolved gives the same code.

The LandXML terrain export accepts and refuses the same selections as before. It writes `epsgCode` when every selected terrain's CRS resolves to the same non-compound code, so a code marked compound in another attribute (`MapZone 'EPSG:2056+5728'`) now omits it.
