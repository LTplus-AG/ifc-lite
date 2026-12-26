---
"@ifc-lite/wasm": minor
---

Long thin extrusions keep their end caps. A profile more than 10,000 times as long as it is wide lost both caps, so a 5 m foil of 0.4 mm was an open shell with two thirds of its volume in a millimetre file. The same foil in a metre file was complete, because the limit was compared in file units. The limit is gone, and a shape now gets the same triangles in millimetres, metres and feet. An extrusion so thin that mesh cleanup removes some of its faces (under about 0.015 mm) still loses them, now in every drawing path.

In the Rust crate `ifc-lite-geometry`, the constant `math::tol::MIN_PROFILE_DIMENSION` is deprecated because nothing uses it any more. It keeps its value.
