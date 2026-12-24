---
"@ifc-lite/wasm": patch
"@ifc-lite/geometry": patch
"@ifc-lite/export": patch
"@ifc-lite/server-bin": patch
---

In a file that holds several projects in different length or angle units, 2D symbols, grid lines, alignments and extracted profiles are now read in the units of the project they belong to, as the 3D geometry already is. The same goes for lengths in the Rust data model (storey elevations, placements, material thicknesses), the swept-disk and extrusion definitions, and the quantity, rebar, construction, section and Rhino exports. They were all read in the first project's units, or for section cuts in the last project's, so values of a millimetre project beside a metre project came out a thousand times too large. An element that belongs to several such projects is read in the units of the first link in the file, and a record that two of them share is reported instead of being counted silently in one of them. Putting a texture on an element of such a later project is refused with a reason, because its size would come out wrong; elements of the first project are textured as before. Files with one project, or with projects in equal units, give exactly the same output as before.
