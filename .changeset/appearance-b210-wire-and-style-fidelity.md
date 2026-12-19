---
"@ifc-lite/wasm": major
---

Appearance planning now sees the same surface colours as model loading and refuses inputs it used to accept but could not write correctly.

Breaking: some inputs that used to return a plan now throw.
- `planAppearance` with the Preserve policy throws when `sourceRevision` is longer than 4096 bytes. The evaluated-occurrence policy already did this.
- `planPageAppearance` and `planMeshTransfer` throw when the source `IfcSurfaceStyle.Side` is not an `IfcSurfaceSide` value, or when its `Styles` list holds something other than a reference. These used to be written into the authored style as a reference or a number, or dropped without notice.
- A single-colour `IfcIndexedColourMap` now gives the source surface its real colour and opacity in appearance planning. A translucent one is refused, like any other translucent untextured surface. An evaluated conversion that would lose the colour also fails its colour check now, where it used to drop the colour silently.

Other changes:
- A layer label that the host writer would read as a STEP token, such as `\u{feff}#123`, now excludes the product. A label like `#abc` is accepted.
- A texture index written as a REAL (`3.`) excludes the product. The renderer already ignores that map.
- A PDF fill plan made with a conversion clip now includes the clip in `requestSha256`. Plans without a clip keep their digest.
- A source `IfcSurfaceStyle` with no `Side` (`$`) is now written with `.BOTH.`. `Side` is mandatory, and `$` used to be copied through.
