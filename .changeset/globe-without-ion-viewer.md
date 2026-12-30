---
"@ifc-lite/viewer": minor
---

The 3D World no longer needs Cesium ion. Terrain and satellite images come from Mapterhorn, streets from OpenFreeMap and buildings around the model from Overture Maps, all without a token or account (#14678).

`VITE_CESIUM_ION_TOKEN` is no longer read. Self-hosted copies that set it lose Cesium World Terrain, Bing imagery and photorealistic tiles as a default for all users. A user with a Cesium ion token of their own can keep it in the browser under Site → Base map → "Use your own Cesium ion token" and gets that account's sources as before.
