# Provider fixtures

`amsterdam-bgt.json.gz` holds six captured GeoJSON pages of the
[Basisregistratie Grootschalige Topografie](https://api.pdok.nl/kadaster/bgt/ogc/v1)
(BGT) by Kadaster, served by PDOK: `waterdeel`, `wegdeel` (three pages),
`overbruggingsdeel` and `vegetatieobject_punt` for RD New (EPSG:28992) bounds
120600, 487100, 120800, 487300 in Amsterdam. PDOK publishes the BGT under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The pages are
unchanged except for being collected in one compressed JSON object. They were
requested without a lifecycle filter, so they include historical records.
