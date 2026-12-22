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
const PLATE_BODY: &str = "sha256-6a1297d2f5017040e204d22bfba2e4b000c588602faa1d9e633c01fb24a750ca";
const VESSEL_BODY: &str = "sha256-4f5ab119c742d587038ad57522bf2d031cd3cd8d51a8b7535e947474502cbfac";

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

/// The points of `drilled` are the plate's and, on both faces, a ring at each hole, where the row's
/// numbers put it. A hole passes the faces, so the kernel cuts its sides there: it may leave a
/// point between two of a ring too.
fn assert_drilled(plate: &Mesh, drilled: &Mesh) {
    use std::f64::consts::TAU;
    // The kernel's step and bake's rounding.
    const NEAR: f64 = 1.5e-6;
    let level = |pick: fn(f64, f64) -> f64| {
        let heights = plate.points.iter().map(|p| p[2]);
        heights.reduce(pick).expect("the plate has points")
    };
    // Eight holes of 18 mm on a circle of 160 mm, the first 22.5 degrees from the back.
    let around = |[x, y]: [f64; 2], radius: f64, angle: f64| {
        [x + radius * angle.cos(), y + radius * angle.sin()]
    };
    let mut rings = Vec::new();
    for z in [level(f64::min), level(f64::max)] {
        for hole in 0..8 {
            let turn = 0.25 + 22.5 / 360.0 + f64::from(hole) / 8.0;
            let centre = around([0.0; 2], 0.08, turn * TAU);
            let ring = (0..32).map(|k| around(centre, 0.009, f64::from(k) / 32.0 * TAU));
            rings.push(ring.map(|[x, y]| [x, y, z]).collect::<Vec<_>>());
        }
    }

    for want in plate.points.iter().chain(rings.iter().flatten()) {
        let found = drilled
            .points
            .iter()
            .any(|p| distance(*p, *want, *want) < NEAR);
        assert!(found, "no point at {want:?}");
    }
    for p in &drilled.points {
        let of_plate = plate.points.iter().any(|q| distance(*p, *q, *q) < NEAR);
        let of_ring = rings.iter().any(|ring| {
            let next = ring.iter().cycle().skip(1);
            ring.iter()
                .zip(next)
                .any(|(a, b)| distance(*p, *a, *b) < NEAR)
        });
        assert!(of_plate || of_ring, "{p:?} is on no ring");
    }
}

/// From `p` to the nearest place between `a` and `b`.
fn distance(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let from_a = |q: [f64; 3]| [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
    let dot = |u: [f64; 3], v: [f64; 3]| u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    let (along, to) = (from_a(b), from_a(p));
    let long = dot(along, along);
    let t = if long > 0.0 {
        (dot(to, along) / long).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let off = [0, 1, 2].map(|k| to[k] - t * along[k]);
    dot(off, off).sqrt()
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
    assert_drilled(plate, drilled);

    assert_eq!(bake.children()["Body"].output_digest, VESSEL_BODY);
}
