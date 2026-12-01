---
"@ifc-lite/wasm": minor
---

Rust-only: in `ifc-lite-export`, a `Skeleton` can place its site in the project's world through `site_placement` (or `with_site_placement`), a row-major 4x4 in metres like `NewPlacement::matrix`. The site's `IfcLocalPlacement` is written with that `Location`, `Axis` and `RefDirection`, and the building stays at the site's origin, placed relative to it. A matrix that is not a rotation and a translation (scaled, sheared, mirrored or non-finite) is refused. Without one the skeleton writes the same bytes as before.
