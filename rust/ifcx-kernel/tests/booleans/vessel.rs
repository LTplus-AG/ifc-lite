// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Definitions whose bake needs the kernel, with digests every target must give: a drilled plate,
//! and the largest row of ifcx-param's reference expansion vessel, with a flange drilled eight
//! times.

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

use std::collections::BTreeMap;

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::definition::{Catalogs, Definition, Package};
use ifcx_param::document::Document;
use ifcx_param::kernel::{Kernel, KernelFailure, Mesh};

use super::solids::{assert_closed, ngon_area, volume};

const DRILLED_PLATE: &str = include_str!("../fixtures/drilled-plate.json");
const VESSEL: &str = include_str!("../fixtures/expansion-vessel.json");
const PRODUCTS: &str = include_str!("../fixtures/expansion-vessel-catalog.json");

/// The outputDigests of each `Body` through ifc-lite. A change to the boolean kernel's triangles
/// moves them, and so does an ifcx-param version with other mesh rules. The plate's is in
/// `rust/wasm-bindings/tests/ifcx_param_slice.rs` and
/// `scripts/lib/wasm-ifcx-param-slice-contracts.mjs` too.
const PLATE_BODY: &str = "sha256-0000000000000000000000000000000000000000000000000000000000000001";
const VESSEL_BODY: &str = "sha256-0000000000000000000000000000000000000000000000000000000000000000";

/// [`IfcLiteKernel`], keeping what each `difference` was asked and answered.
#[derive(Default)]
struct Watched {
    cuts: Vec<(Mesh, Vec<Mesh>, Mesh)>,
}

impl Kernel for Watched {
    fn difference(&mut self, first: &Mesh, others: &[Mesh]) -> Result<Mesh, KernelFailure> {
        let out = IfcLiteKernel.difference(first, others)?;
        self.cuts
            .push((first.clone(), others.to_vec(), out.clone()));
        Ok(out)
    }

    fn union(&mut self, operands: &[Mesh]) -> Result<Mesh, KernelFailure> {
        IfcLiteKernel.union(operands)
    }
}

#[test]
fn a_drilled_plate_bakes() {
    let bake = Definition::load(DRILLED_PLATE)
        .expect("the plate loads")
        .evaluate(&BTreeMap::new(), &["Body".to_string()])
        .expect("the plate evaluates")
        .bake(&mut IfcLiteKernel)
        .expect("the plate bakes");
    let body = &bake.children()["Body"];
    assert_closed(&body.mesh);
    let want = (0.2 * 0.1 - ngon_area(0.0125)) * 0.01;
    let got = volume(&body.mesh);
    assert!((got - want).abs() < 1e-8, "volume {got}, expected {want}");
    assert_eq!(body.output_digest, PLATE_BODY);
}

#[test]
fn the_vessel_of_2000_litres_bakes() {
    let doc = Document::load(VESSEL).expect("the vessel loads");
    let package = Package::load(PRODUCTS).expect("its products load");
    let products = |_: &str, _: &str| Some(PRODUCTS.to_string());
    let catalogs = Catalogs::default();
    let values = doc
        .type_nodes(
            Some((package.pin(), package.digest())),
            &BTreeMap::new(),
            &products,
            &catalogs,
        )
        .expect("the products fit")
        .values("V2000", &products)
        .expect("the row resolves");
    let evaluation = doc
        .definition()
        .evaluate(&values, &["Body".to_string()])
        .expect("the row evaluates");

    let mut kernel = Watched::default();
    let bake = evaluation.bake(&mut kernel).expect("the row bakes");

    let [(plate, holes, drilled)] = kernel.cuts.as_slice() else {
        panic!("{} differences", kernel.cuts.len())
    };
    assert!(!holes.is_empty());
    assert_closed(drilled);
    // Eight holes of 18 mm through the 17 mm of the plate under its raised face.
    let want = volume(plate) - 8.0 * ngon_area(0.009) * 0.017;
    let got = volume(drilled);
    assert!((got - want).abs() < 1e-7, "volume {got}, expected {want}");

    assert_eq!(bake.children()["Body"].output_digest, VESSEL_BODY);
}
