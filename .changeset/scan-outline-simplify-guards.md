---
"@ifc-lite/wasm": patch
---

Scan outline and mesh simplification no longer corrupt or overflow on edge inputs. The scan outline distance transform squares indices in f64 rather than `usize`, which overflowed on wasm32 for grid sides of 65 536 cells or more. `ScanOutlineOptions::min_cells` saturates instead of overflowing when called before validation. One-edge thin-wall end caps are kept rather than discarded. The ring-crossing bucket grid stays bounded for long, thin ring spreads. In mesh simplification, NaN vertices no longer weld or cluster into geometry at the origin, NaN-measured components are never dropped as cavities, and a NaN target ratio leaves the mesh untouched.
