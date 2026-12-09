// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writes `param-slice.ifcx`: the lever handle and the basin B600 evaluated by ifcx-param and
//! baked through the ifc-lite kernel. Load it in the viewer like any IFCX file.
//!
//! `cargo run -p ifc-lite-ifcx-kernel --example bake_writer -- <out.ifcx>`

#[path = "../tests/slice/mod.rs"]
mod slice;

fn main() -> std::io::Result<()> {
    let out = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "param-slice.ifcx".into());
    std::fs::write(&out, slice::write_slice())?;
    println!("wrote {out}");
    Ok(())
}
