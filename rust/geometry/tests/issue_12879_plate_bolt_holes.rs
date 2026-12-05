// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12879: the bolt holes of a steel plate drew in the viewer as jagged
//! polygons. The fixture is a plate like the reported one: 200 x 80 x 10 mm,
//! turned 45° about Y, with an Ø18 mm and an Ø22 mm hole cut by
//! `IfcOpeningElement`s (millimetres, IFC4).
//!
//! The kernel's holes are round; the defect was the renderer's ~1 mm vertex
//! lattice (see `packages/renderer/src/quantize-holes-12879.test.ts` and
//! `a_plate_with_bolt_holes_stays_on_the_f32_path_12879` in the wasm encoder).
//! This pins the kernel side: no tolerance or merge moves a rim vertex off
//! its circle (#7941 was such a case for rectangular cutters).

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Point3, Vector3};

const FIXTURE: &str = include_str!("fixtures/issue_12879_plate_bolt_holes.ifc");

#[test]
fn both_bolt_holes_stay_round_in_the_kernel_12879() {
    let entity_index = ifc_lite_core::build_entity_index(FIXTURE);
    let mut decoder = EntityDecoder::with_index(FIXTURE, entity_index);
    let router = GeometryRouter::with_units(FIXTURE, &mut decoder);
    let plate = decoder.decode_by_id(56).expect("decode the plate");
    // The two openings void the plate (#70, #90).
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(56, vec![68, 88])].into_iter().collect();
    let mesh = router
        .process_element_with_voids(&plate, &mut decoder, &voids)
        .expect("mesh the plate");
    assert!(mesh.triangle_count() > 0, "the plate meshed to nothing");
    assert!(
        mesh.positions.iter().all(|v| v.is_finite()),
        "non-finite position"
    );

    // The plate's placement (#40-#43), in metres: local X, Y and Z (the extrusion) in world coordinates.
    let at = Point3::new(1.234, 0.567, 0.890);
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let (x, y, z) = (
        Vector3::new(h, 0.0, -h),
        Vector3::new(0.0, 1.0, 0.0),
        Vector3::new(h, 0.0, h),
    );
    // The holes: centre in the plate's XY, radius (#60-#62, #80-#82).
    let holes = [((-0.050, 0.0), 0.009), ((0.010, 0.015), 0.011)];

    let mut rims = [0usize; 2];
    for v in mesh.positions.chunks_exact(3) {
        let world = Point3::new(
            mesh.origin[0] + v[0] as f64,
            mesh.origin[1] + v[1] as f64,
            mesh.origin[2] + v[2] as f64,
        );
        let d = world - at;
        let (lx, ly, lz) = (d.dot(&x), d.dot(&y), d.dot(&z));
        assert!(
            (-1e-6..=0.010 + 1e-6).contains(&lz),
            "vertex {world:?} off the plate's thickness: {lz}"
        );
        for (k, &((cx, cy), r)) in holes.iter().enumerate() {
            let from_centre = (lx - cx).hypot(ly - cy);
            // Every vertex near a hole lies on its circle (to a micrometre): nothing snapped, merged or buffered it.
            if from_centre < r + 0.001 {
                assert!(
                    (from_centre - r).abs() < 1e-6,
                    "hole {k}: vertex {from_centre} m from its centre, radius {r}"
                );
                rims[k] += 1;
            }
        }
    }
    // Both faces carry each rim, finely enough that a millimetre lattice cannot hold it.
    for (k, n) in rims.into_iter().enumerate() {
        assert!(n >= 2 * 24, "hole {k}: only {n} rim vertices");
    }
}
