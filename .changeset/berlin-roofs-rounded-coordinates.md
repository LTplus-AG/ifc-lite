---
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

Many roofs that were missing on Berlin's detailed buildings are now drawn. The city publishes its coordinates in millimetres, and that rounding alone bends a roof slightly. `parseCityGmlBytes` now keeps such a surface, in every CityGML file whose coordinates have three or more decimals, and notes it as `surface_quantization_accepted`. A surface that is bent by more than the rounding is still left out and reported.
