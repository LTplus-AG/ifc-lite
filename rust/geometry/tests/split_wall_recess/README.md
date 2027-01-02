# Split-wall recesses

For #11321, the wall and recess share their authored rectangular axes. The active flush sweep checks 70 combinations of wall angle, finish length and opening direction. Each mesh must have zero signed unmatched edges at stored coordinates and at 1 mm, and its volume must be within 0.6 L of the authored solid.

For #11423, `each_host_preserves_merge_base` runs the production geometry router in fresh processes on its default route and with all three rectangular shortcuts disabled. It exercises the 90 wall/cutter combinations, 24 straight-wall cases and 10 multiple-opening cases. It retains four edge counts for every host and the volume limits for aligned and multiple-opening cases from merge base `aacea2ea9113605e2af7472f1c1dc6512ad8b5d3`. Signed error is in litres. The counts in order are exact unmatched, exact overused, 1 mm unmatched and 1 mm overused. The optional second group of columns records where the manifold gate changes the result. The topology gate yielded the same measurements as its corresponding build without that gate.

Run both active suites with the default features and the manifold gate.

```sh
cargo test -p ifc-lite-geometry --test split_wall_recess --test split_wall_recess_tilted
cargo test -p ifc-lite-geometry --features csg_manifold_gate --test split_wall_recess --test split_wall_recess_tilted
```

## Independently tilted cutters (#14853)

On both routes, the active sweep checks independently turned single recesses against the calculated volume within 0.15 L and requires zero unmatched edges at stored precision and at 1 mm. These rows use `calculated` in the volume column. The focused test measures the volume of the stored corners, without the rounding to the kernel grid that the sweep's volume includes. It also checks the exposed core and the finish at a grazing jamb, including a finish inset by 100 mm at each end.
