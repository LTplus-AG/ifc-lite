# ifc-lite-ifcx-kernel

The [`ifcx-param`](https://crates.io/crates/ifcx-param) `Kernel` over `ifc-lite-geometry`.
`ifcx-param` evaluates a parametric object definition to records and bakes them through a
kernel; this crate is the one ifc-lite brings:

```rust,ignore
let bake = evaluation.bake(&mut ifc_lite_ifcx_kernel::IfcLiteKernel)?;
```

For `block` and `extrude` the spec fixes the mesh exactly, so the kernel returns `ifcx-param`'s
rules mesh after ifc-lite has extruded the outline; a solid ifc-lite cannot build is rejected.

`cargo run -p ifc-lite-ifcx-kernel --example bake_writer -- apps/viewer/public/samples/param-slice.ifcx`
(from the repo root) writes two
example definitions, evaluated and baked, as an IFCX file the viewer loads; its `IfcProject`
embeds both definitions and the bake profile, so a reader can re-evaluate an edited value. The
viewer's copy is `apps/viewer/public/samples/param-slice.ifcx`. The tests pin each
baked child's outputDigest and node path to the ifcx-param examples, natively and on wasm32
(`wasm-pack test --node rust/ifcx-kernel --test kernel`).

Not published yet: a workspace member until the PR that first publishes it.

Licensed under MPL-2.0; see LICENSE.
