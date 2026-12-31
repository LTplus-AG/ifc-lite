// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15208. Drawing a wall at a distant profile offset and cancelling it
//! with Position must give the same wall as drawing it locally.

use ifc_lite_core::{build_entity_index, EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    BoolFailureReason, BooleanClippingProcessor, GeometryProcessor, TessellationQuality,
};
use ifc_lite_testkit::mesh::signed_volume;

fn wall(offset: f64, degrees: i32, unit: f64, elevation: f64) -> String {
    let (sin, cos) = f64::from(degrees).to_radians().sin_cos();
    let point = |x: f64, y: f64| {
        let u = (offset + x * cos - y * sin) * unit;
        let v = (x * sin + y * cos) * unit;
        format!("({u:.15},{v:.15})")
    };
    let ring = [(-2., 0.), (2., 0.), (2., 0.2), (-2., 0.2), (-2., 0.)]
        .map(|(x, y)| point(x, y))
        .join(",");
    let prefix = if unit == 1. { "$" } else { ".MILLI." };
    ifc_lite_testkit::step_file(
        "IFC4",
        &[format!(
            "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);
#2=IFCCARTESIANPOINTLIST2D(({ring}));
#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);
#4=IFCCARTESIANPOINT(({back:.15},0.,{z:.15}));
#5=IFCDIRECTION(({cos:.15},{sin:.15},0.));
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCAXIS2PLACEMENT3D(#4,$,$);
#9=IFCEXTRUDEDAREASOLID(#3,#7,#6,{height:.15});
#10=IFCCARTESIANPOINT(({x:.15},{y:.15},0.));
#11=IFCPLANE(#12);
#12=IFCAXIS2PLACEMENT3D(#10,#5,#6);
#13=IFCPOLYGONALBOUNDEDHALFSPACE(#11,.T.,#7,$);
#14=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#13);
#20=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);
#21=IFCUNITASSIGNMENT((#20));
#22=IFCPROJECT('3thinProject0000000001',$,'Test',$,$,$,$,(#23),#21);
#23=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#25,$);
#24=IFCCARTESIANPOINT((0.,0.,0.));
#25=IFCAXIS2PLACEMENT3D(#24,$,$);
#26=IFCLOCALPLACEMENT($,#25);
#27=IFCSHAPEREPRESENTATION(#23,'Body','Clipping',(#14));
#28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));
#29=IFCWALL('2thinProject0000000001',$,'Wall',$,$,#26,#28,$,$);",
            z = elevation * unit,
            back = -offset * unit,
            height = 3.1 * unit,
            x = 2. * cos * unit,
            y = 2. * sin * unit
        )],
    )
}

fn remaining_volume(offset: f64, degrees: i32, unit: f64) -> f64 {
    let content = wall(offset, degrees, unit, 0.);
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    assert_eq!(decoder.length_unit_scale(), 1. / unit);
    let item = decoder.decode_by_id(14).unwrap();
    let boolean = BooleanClippingProcessor::new();
    let mesh = boolean
        .process(
            &item,
            &mut decoder,
            &IfcSchema::new(),
            TessellationQuality::Medium,
        )
        .unwrap();
    assert!(boolean
        .take_failures()
        .iter()
        .any(|f| { f.reason == BoolFailureReason::PolygonalBoundedHalfSpaceFallback }));
    signed_volume(&mesh.positions, &mesh.indices) / unit.powi(3)
}

#[test]
fn a_failed_bounded_cut_at_the_end_face_keeps_the_whole_wall() {
    // The boundary is absent. The fallback plane covers the whole wall,
    // so it cannot justify removing any of it (#14808).
    let mut failures = 0;
    for offset in [0., 50., 500., 5000.] {
        for unit in [1., 1000.] {
            let mut skins = 0;
            let wrong = (0..360)
                .step_by(5)
                .filter(|&angle| {
                    let volume = remaining_volume(offset, angle, unit);
                    skins += usize::from(volume.abs() < 0.01);
                    !volume.is_finite() || (volume - 4. * 0.2 * 3.1).abs() > 1.0e-5
                })
                .count();
            println!("{offset} m offset, {unit} units/m: {wrong}/72 wrong volumes ({skins} skins)");
            failures += wrong;
        }
    }
    assert_eq!(failures, 0);
}

/// The end plane is vertical. Raising the wall cannot change which side
/// of the plane its corners lie on. Compare in world metres after restoring
/// each mesh's origin, without assuming a particular triangulation.
#[test]
fn issue_15208_cancelled_offsets_keep_the_same_world_corners() {
    use ifc_lite_geometry::GeometryRouter;
    use ifc_lite_testkit::mesh::{open_edges, Key};

    // Allow one f32 rounding step at the two-metre end for each frame.
    let tolerance = 2. * f64::from(2.0_f32.next_up() - 2.);
    for (far, angle, z) in [(20.2, 0, 0.), (5000., 5, 650.)] {
        let corners = |offset, local| {
            let content = wall(offset, angle, 1., z);
            let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
            let wall = decoder.decode_by_id(29).unwrap();
            let router = GeometryRouter::with_scale_and_local_frame(1., local);
            let mesh = router.process_element(&wall, &mut decoder).unwrap();
            assert_eq!(mesh.origin != [0.; 3], local);
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            // The placed top at 653.1 m is itself rounded to f32.
            let height = f64::from((z + 3.1) as f32) - z;
            let open = open_edges(&mesh.positions, &mesh.indices, Key::Bits);
            assert!(
                (volume - 4. * 0.2 * height).abs() < 1e-5 && open == 0,
                "offset={offset}, z={z}, local={local}: {volume} m³, {open} open edges"
            );
            mesh.indices
                .iter()
                .map(|&index| {
                    [0, 1, 2]
                        .map(|k| mesh.origin[k] + f64::from(mesh.positions[3 * index as usize + k]))
                })
                .collect::<Vec<_>>()
        };
        let near = corners(0., false);
        for (offset, local) in [(0., true), (far, false), (far, true)] {
            let placed = corners(offset, local);
            for (a, b) in [(&near, &placed), (&placed, &near)] {
                for p in a {
                    assert!(
                        b.iter()
                            .any(|q| (0..3).all(|i| (p[i] - q[i]).abs() <= tolerance)),
                        "{p:?} missing at offset={offset}, z={z}, local={local}"
                    );
                }
            }
        }
    }
}

/// Corners in world metres, with the origin of the mesh restored.
fn world_corners(mesh: &ifc_lite_geometry::Mesh) -> Vec<[f64; 3]> {
    let at = |&i: &u32| {
        [0, 1, 2].map(|k| mesh.origin[k] + f64::from(mesh.positions[3 * i as usize + k]))
    };
    mesh.indices.iter().map(at).collect()
}

/// Each corner of one mesh lies on a corner of the other, within one f32
/// rounding step at the two-metre end for each of them.
fn assert_same_corners(near: &[[f64; 3]], far: &[[f64; 3]], what: &str) {
    let tolerance = 2. * f64::from(2.0_f32.next_up() - 2.);
    for (a, b) in [(near, far), (far, near)] {
        for p in a {
            let off = |q: &[f64; 3]| (0..3).map(|k| (p[k] - q[k]).abs()).fold(0., f64::max);
            let nearest = b.iter().map(off).fold(f64::MAX, f64::min);
            assert!(nearest <= tolerance, "{what}: {p:?} is {nearest} m off");
        }
    }
}

/// The wall of [`wall`] without its clipping, as `solid`, and `more` records.
fn unclipped(offset: f64, degrees: i32, solid: &str, more: &str) -> String {
    let file = wall(offset, degrees, 1., 0.);
    let (start, end) = (file.find("#9=").unwrap(), file.find("#10=").unwrap());
    let body = format!("{}{solid}\n{more}\n{}", &file[..start], &file[end..]);
    body.replace("'Body','Clipping',(#14)", "'Body','SweptSolid',(#9)")
}

/// The path that cuts through-openings in the profile plane extrudes the host
/// again from its profile, so it needs the same shift as the host's own mesh.
#[test]
fn a_through_opening_in_a_distant_wall_keeps_its_corners() {
    use ifc_lite_geometry::{take_bool2d_stats, GeometryRouter};

    for (far, angle) in [(129., 0), (5000., 5)] {
        let corners = |offset, local| {
            let (sin, cos) = f64::from(angle).to_radians().sin_cos();
            let ring = [(-0.5, 0.05), (0.5, 0.05), (0.5, 0.15), (-0.5, 0.15), (-0.5, 0.05)]
                .map(|(x, y): (f64, f64)| format!("({:.15},{:.15})", x * cos - y * sin, x * sin + y * cos))
                .join(",");
            let content = unclipped(
                offset,
                angle,
                "#9=IFCEXTRUDEDAREASOLID(#3,#7,#6,3.1);",
                &format!(
                    "#40=IFCCARTESIANPOINTLIST2D(({ring}));
#41=IFCINDEXEDPOLYCURVE(#40,$,.F.);
#42=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#41);
#43=IFCCARTESIANPOINT((0.,0.,-1.));
#44=IFCAXIS2PLACEMENT3D(#43,$,$);
#45=IFCEXTRUDEDAREASOLID(#42,#44,#6,5.);
#46=IFCSHAPEREPRESENTATION(#23,'Body','SweptSolid',(#45));
#47=IFCPRODUCTDEFINITIONSHAPE($,$,(#46));
#48=IFCOPENINGELEMENT('2thinProject0000000002',$,'Opening',$,$,#26,#47,$,$);"
                ),
            );
            let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
            let host = decoder.decode_by_id(29).unwrap();
            let voids = [(29, vec![48])].into_iter().collect();
            take_bool2d_stats();
            let mesh = GeometryRouter::with_scale_and_local_frame(1., local)
                .process_element_with_voids(&host, &mut decoder, &voids)
                .unwrap();
            assert_eq!(take_bool2d_stats(), (1, 1), "the profile plane path cuts it");
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            assert!((volume - (4. * 0.2 - 0.1) * 3.1).abs() < 1e-3, "offset {offset}: {volume}");
            world_corners(&mesh)
        };
        let near = corners(0., false);
        for (offset, local) in [(0., true), (far, false), (far, true)] {
            let what = format!("offset {offset}, angle {angle}, local {local}");
            assert_same_corners(&near, &corners(offset, local), &what);
        }
    }
}

/// A taper is rounded before Position as well. Its end is half as thick here.
#[test]
fn a_distant_tapered_wall_keeps_its_corners() {
    use ifc_lite_geometry::GeometryRouter;

    for (far, angle) in [(129., 0), (5000., 5)] {
        let corners = |offset: f64, local| {
            let (sin, cos) = f64::from(angle).to_radians().sin_cos();
            let ring = [(-2., 0.), (2., 0.), (2., 0.1), (-2., 0.1), (-2., 0.)]
                .map(|(x, y): (f64, f64)| {
                    format!("({:.15},{:.15})", offset + x * cos - y * sin, x * sin + y * cos)
                })
                .join(",");
            let content = unclipped(
                offset,
                angle,
                "#9=IFCEXTRUDEDAREASOLIDTAPERED(#3,#7,#6,3.1,#42);",
                &format!(
                    "#40=IFCCARTESIANPOINTLIST2D(({ring}));
#41=IFCINDEXEDPOLYCURVE(#40,$,.F.);
#42=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#41);"
                ),
            );
            let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
            let wall = decoder.decode_by_id(29).unwrap();
            let mesh = GeometryRouter::with_scale_and_local_frame(1., local)
                .process_element(&wall, &mut decoder)
                .unwrap();
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            assert!((volume - 4. * 0.15 * 3.1).abs() < 1e-2, "offset {offset}: {volume}");
            world_corners(&mesh)
        };
        let near = corners(0., false);
        for (offset, local) in [(0., true), (far, false), (far, true)] {
            let what = format!("offset {offset}, angle {angle}, local {local}");
            assert_same_corners(&near, &corners(offset, local), &what);
        }
    }
}
