// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A068 (#14048): a georeferenced `IfcAlignment` ribbon keeps its width.
//!
//! The product path meshed the alignment's axis in absolute file units and
//! narrowed it to f32 whole. At a national-grid northing (5,500 km, here in a
//! millimetre file) one f32 step is 512 mm, so the 0.5 mm ribbon was rounded
//! to nothing or to a step wide before the model RTC could remove the offset.
//! It is now meshed about an f64 anchor that placement adds back in f64.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh};

const SOURCE: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);\
#10=IFCCARTESIANPOINT((500000000.,5500000000.,0.));#11=IFCCARTESIANPOINT((500004000.,5500000000.,0.));\
#12=IFCPOLYLINE((#10,#11));\
#20=IFCALIGNMENT('0000000000000000000000',$,'Axis',$,$,#3,#12,$,$);";

fn process(rtc_m: (f64, f64, f64)) -> Mesh {
    let mut decoder = EntityDecoder::new(SOURCE);
    let element = decoder.decode_by_id(20).unwrap();
    let mut router = GeometryRouter::with_scale_and_local_frame(0.001, false);
    router.set_rtc_offset(rtc_m);
    router.process_element(&element, &mut decoder).expect("the alignment meshes")
}

/// The world (RTC-frame) position of vertex `i`, in metres.
fn world(mesh: &Mesh, i: usize) -> [f64; 3] {
    std::array::from_fn(|k| f64::from(mesh.positions[i * 3 + k]) + mesh.origin[k])
}

fn area(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [0, 1, 2].map(|j| nalgebra::Vector3::from(world(mesh, t[j] as usize)));
            (b - a).cross(&(c - a)).norm() * 0.5
        })
        .sum()
}

#[test]
fn georeferenced_millimetre_alignment_keeps_its_ribbon_width_a068() {
    let mesh = process((500_000.0, 5_500_000.0, 0.0));
    assert!(!mesh.indices.is_empty());
    // 4 m long, 0.5 mm wide (the ribbon's fixed 0.25 file-unit half-width).
    let expected = 4.0 * 0.0005;
    assert!((area(&mesh) - expected).abs() < expected * 1e-3, "area {} m², expected {expected}", area(&mesh));
    for i in 0..mesh.positions.len() / 3 {
        let [x, y, z] = world(&mesh, i);
        assert!((-1e-6..=4.0 + 1e-6).contains(&x), "x {x}");
        assert!(y.abs() <= 0.00025 + 1e-7, "y {y}");
        assert!(z.abs() <= 1e-9, "z {z}");
    }
}
