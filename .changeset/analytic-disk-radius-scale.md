---
"@ifc-lite/wasm": major
---

Swept-disk analytic export (`extractSweptDiskDescriptions`, and the definition and rebar-schedule views built on the same walk) now refuses a disk whose radius cannot be represented in metres. A radius or inner radius that the model length unit overflows to infinity or underflows to zero used to be published, as a non-finite (JSON `null`) or zero `Radius`. Now the product is omitted and a `product #…, solid #…: disk radius is not representable in metres` diagnostic is reported. A world radius that the occurrence scale underflows to zero, or that collapses the annulus, is now `Unsupported` instead of a `Complete` zero-radius disk.

`calibrateAppearancePlane` no longer rejects a raster whose top-left corner lies a fraction of a millimetre from the first measured point on a georeferenced anchor. Before, it raised a "coordinate precision" error there, while a corner exactly on that point was accepted.
