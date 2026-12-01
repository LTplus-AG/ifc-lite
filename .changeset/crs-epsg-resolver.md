---
"@ifc-lite/wasm": minor
---

CityJSON, the GeoParquet footprints and the LandXML terrain export now read the EPSG code of an `IfcProjectedCRS` from every place a file states it, not only a `Name` written `EPSG:<code>`. Accepted: `Name` as `EPSG 2056`, `EPSG::2056`, an OGC URN or URL; a bare number when `MapProjection` is `EPSG` or `Description` starts with EPSG; `MapProjection 'EPSG'` with the code in `MapZone` (Bentley OpenRoads writes `Name 'NC83'` this way); a UTM zone and hemisphere with a WGS 84, ETRS89 or NAD83 datum; EPSG CRS names such as `ETRS89 / UTM zone 32N` or `CH1903+ / LV95`; and the top-level identifier of an IFC4X3 `IfcWellKnownText`. A code spelled in `Name` wins over any other place (CityJSON and GeoParquet warn with the other code), so no model that exported a CRS from its `Name` loses it. Without one, places that state different codes leave the CRS unresolved, and the warning names both. A label such as `NC83` alone is still not looked up.
