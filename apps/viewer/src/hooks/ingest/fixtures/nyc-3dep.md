# Midtown Manhattan ground sample

Data available from U.S. Geological Survey, National Geospatial Program.
[Public domain and requested attribution](https://www.usgs.gov/faqs/are-there-any-costs-or-restrictions-usage-data-downloaded-national-map).

Captured on 2026-12-30 from [3DEP Bare Earth DEM Dynamic](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer).
The 100 m viewer request for the Empire State Building uses the WGS 84 cell
`[-73.9860, 40.7480, -73.9848, 40.7490]`. Both GETs returned HTTP 200 and
`Access-Control-Allow-Origin: *` with an Origin header and no credentials.

- `nyc-3dep.json` is the original catalogue response for the padded UTM 18N extent
  `585501,4511175,585807,4511491`. Three primary items reported NAVD88.
- `nyc-3dep.tif.gz` contains the original [exportImage](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/)
  response with [mosaic lock](https://developers.arcgis.com/documentation/common-data-types/mosaic-rules.htm)
  on IDs 100519, 21911 and 90810 in that order, bilinear interpolation and rendering set to None.
  The GeoTIFF declares EPSG:32618 only. The vertical reference comes from the locked items.
  The service is mutable, so future requests must query the IDs again.

GDAL reported 153 columns and 158 rows, pixel sizes +2 and −2 m, and heights
from 9.157 to 22.239 m. To inspect this capture offline, run these commands in this directory.

```sh
gdalinfo -mm /vsigzip/nyc-3dep.tif.gz
gdallocationinfo -valonly /vsigzip/nyc-3dep.tif.gz 65 81
```

Pixel (65, 81) is centred at (585632, 4511328) and reads 15.19004 m.
The digits identify the recorded sample for comparison with the decoder.
They do not indicate survey accuracy.
