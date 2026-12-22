---
"@ifc-lite/site-context": patch
"@ifc-lite/wasm": minor
---

City model import keeps more of a valid source file and says what it leaves out:

- `parseCityGmlBytes` no longer refuses a CityGML file because it has more than 1,000 unsupported objects, such as trees, or more than 1,000 other problems. Unsupported objects are now one `unsupported_city_object` diagnostic per type, with their number. Unsupported objects in `gml:featureMember` and `gml:featureMembers` are reported too; `complete` used to stay `true`. A member that links to a building of the same file is no longer reported as unresolved. At most 1,000 problems are listed, and a last `diagnostics_not_listed` diagnostic gives the number of any others as `count`.
- `parseCityGmlBytes` keeps every value of a repeated property. The attribute still holds the last value; the earlier ones are in a new `earlierValues` list. It also keeps `genericAttributeSet`, with its members in `attributes` and no `value`, and the unit (`uom`) of a `measureAttribute`. A generic attribute without a name or a value is reported as `attribute_refused`, with the members of a set without a name, and `complete` is then `false`.
- `parseCityJsonBytes` reports a geometry without a `lod` that it leaves out, beside one that has a `lod`, as `missing_lod`, and `complete` is then `false`. It used to skip the geometry without a message. There is one diagnostic per object, with the number of geometries. A `GeometryInstance` is always reported as `unsupported_geometry`. `parseThreeDBagCityJsonBytes` follows the same rules.
- `contextSnapshotFromCityModel` passes the `count` of a diagnostic on to the layer issue.
- `encodeContextSnapshotGlb` allows more metadata for a snapshot with more features: what the snapshot validation allows, and 16,000,000 on top for names, IDs and issues. A large city that was valid could fail at a fixed limit of 16,000,000. `freezeContextSnapshot` no longer has that fixed limit either; its limits of 16 MiB of JSON, 100,000 objects and lists in it, and a manifest of 1 MiB are unchanged. The error for a limit on metadata or geometry says which of them is too large.
