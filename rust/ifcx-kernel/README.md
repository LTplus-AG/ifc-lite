# ifc-lite-ifcx-kernel

The [`ifcx-param`](https://crates.io/crates/ifcx-param) `Kernel` over `ifc-lite-geometry`.
`ifcx-param` evaluates a parametric object definition to records and bakes them through a
kernel; this crate is the one ifc-lite brings:

```rust,ignore
let bake = evaluation.bake(&mut ifc_lite_ifcx_kernel::IfcLiteKernel)?;
```

`ifcx-param` meshes `block`, `extrude` and `revolve` itself and asks the kernel only for a
`difference` or a `union`. Those run on ifc-lite's exact arrangement in f64:

- Coordinates are snapped to 2^-20 m, so a corner on a whole micrometre survives the bake's
  rounding unchanged. Each call works around the middle of its operands, and rejects one more than
  about 4 million km from the origin.
- A corner of a cutter within about 8 micrometres of the plane of a face of the first operand moves
  onto that plane, also where the face itself ends short of it. In a union the corners of all
  operands move like that, between operands whose boxes come this close. So such a corner can move
  by up to 8 micrometres, and a part thinner than that can vanish. More than 32 m off the middle
  the distance grows with the coordinates.
- More than 4 m off the middle, the kernel looks further than those 8 micrometres to tell which side
  of a face is inside another operand, so a gap a little wider can still be too narrow for it. Its
  result is then open, and rejected.
- A result that is open, or whose volume its operands rule out, is rejected. The volume is a coarse
  test: it does not notice a hole that was not cut.
- A call that spends its work budget leaves the instance pending. The budget is for one call, not
  for one instance: the `Kernel` trait does not say where an instance starts. Natively,
  `IFC_LITE_CSG_BUDGET` changes the budget, and with it which instances are pending.
- Flat faces keep the kernel's triangles; they are not merged again.

`cargo run -p ifc-lite-ifcx-kernel --example bake_writer -- apps/viewer/public/samples/param-slice.ifcx`
(from the repo root) writes two
example definitions, evaluated and baked, as an IFCX file the viewer loads; its `IfcProject`
embeds both definitions and the bake profile, so a reader can re-evaluate an edited value. The
viewer's copy is `apps/viewer/public/samples/param-slice.ifcx`. The tests pin each
baked child's outputDigest and node path to the ifcx-param examples, and the `Body` of a drilled
flange to this kernel's own result, natively and on wasm32
(`wasm-pack test --node rust/ifcx-kernel --test kernel`).

Not published yet: a workspace member until the PR that first publishes it.

`tests/fixtures/expansion-vessel*.json` are ifcx-param's reference definition and product list,
CC0-1.0. Its codes come from the ETIM classification model, made available under the
[ODC Attribution License](https://opendatacommons.org/licenses/by/1-0/).

Licensed under MPL-2.0; see LICENSE.
