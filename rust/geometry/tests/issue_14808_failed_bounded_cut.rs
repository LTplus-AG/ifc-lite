// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14808: what stays of a wall when its bounded cut fails and the plane
//! alone stands in for it. Mostly the cut fails here because the half-space has
//! no boundary. The plane may trim the wall down to a thin layer, but not delete
//! it. "Nothing would be left" is what the plane clip cannot tell from its own
//! plane. As 1e-6 of the wall's diagonal it brought a 60 m wall back whole where
//! a layer of 55 micrometres was left; as half an f32 step per corner it cut
//! tilted walls down to a skin, because their corners are rounded twice.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    BoolFailureReason, BooleanClippingProcessor, GeometryProcessor, Mesh, TessellationQuality,
};
use ifc_lite_testkit::mesh::signed_volume;

/// Not an f32, so the wall's top is rounded before the wall is turned.
const HEIGHT: f64 = 3.1;
const THICKNESS: f64 = 0.2;
/// Metres and millimetres.
const UNITS: [f64; 2] = [1.0, 1000.0];
/// Larger than any wall here, in metres.
const BOUNDARY: f64 = 2000.0;

/// A wall of `size` (length, height) that stands at `origin` turned by `degrees`
/// about Y, minus a half-space that removes all but the last `left` m of its height.
/// Zero or negative: the plane lies on the wall's top or above it. First the
/// half-space has lost its boundary, then the plane alone is what the file says,
/// and last the boundary is there and larger than the wall.
fn clipped_walls(
    origin: [f64; 3],
    size: [f64; 2],
    left: f64,
    degrees: f64,
    unit: f64,
) -> [Mesh; 3] {
    let [length, tall] = size;
    let (sin, cos) = degrees.to_radians().sin_cos();
    let (axis, along) = ([sin, 0.0, cos], [cos, 0.0, -sin]);
    let real = |v: f64| format!("{v:.15}");
    let triple = |v: [f64; 3]| v.map(real).join(",");
    let half = length / 2.0;
    let ring: Vec<String> = [
        (-half, 0.0),
        (half, 0.0),
        (half, THICKNESS),
        (-half, THICKNESS),
        (-half, 0.0),
    ]
    .iter()
    .map(|(x, y)| format!("({},{})", real(x * unit), real(y * unit)))
    .collect();
    let boundary = [
        (-1.0, -1.0),
        (1.0, -1.0),
        (1.0, 1.0),
        (-1.0, 1.0),
        (-1.0, -1.0),
    ]
    .map(|(x, y)| {
        format!(
            "({},{})",
            real(x * BOUNDARY * unit),
            real(y * BOUNDARY * unit)
        )
    });
    let top = [0, 1, 2].map(|k| (origin[k] + axis[k] * (tall - left)) * unit);
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            format!(
                "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                ring.join(",")
            ),
            "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
            format!(
                "#4=IFCCARTESIANPOINT(({}));",
                triple(origin.map(|c| c * unit))
            ),
            format!(
                "#5=IFCDIRECTION(({}));\n#6=IFCDIRECTION(({}));",
                triple(axis),
                triple(along)
            ),
            "#7=IFCAXIS2PLACEMENT3D(#4,#5,#6);\n#8=IFCDIRECTION((0.,0.,1.));".into(),
            format!("#9=IFCEXTRUDEDAREASOLID(#3,#7,#8,{});", real(tall * unit)),
            format!("#10=IFCCARTESIANPOINT(({}));", triple(top)),
            "#11=IFCPLANE(#12);\n#12=IFCAXIS2PLACEMENT3D(#10,#5,#6);".into(),
            "#13=IFCPOLYGONALBOUNDEDHALFSPACE(#11,.T.,#7,$);".into(),
            "#14=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#13);".into(),
            "#15=IFCHALFSPACESOLID(#11,.T.);\n#16=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#15);"
                .into(),
            format!(
                "#17=IFCINDEXEDPOLYCURVE(#18,$,.F.);\n#18=IFCCARTESIANPOINTLIST2D(({}));",
                boundary.join(",")
            ),
            "#19=IFCPOLYGONALBOUNDEDHALFSPACE(#11,.T.,#7,#17);".into(),
            "#20=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#19);".into(),
        ],
    );
    let mut decoder =
        EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    [14, 16, 20].map(|id| {
        let item = decoder
            .decode_by_id(id)
            .expect("decode the clipping result");
        let boolean = BooleanClippingProcessor::new();
        let mesh = boolean
            .process(
                &item,
                &mut decoder,
                &IfcSchema::new(),
                TessellationQuality::Medium,
            )
            .expect("process the clipping result");
        let failures = boolean.take_failures();
        let on_record = failures
            .iter()
            .any(|f| f.reason == BoolFailureReason::PolygonalBoundedHalfSpaceFallback);
        // With its boundary the cut may fail or not: that is the kernel's matter.
        assert!(
            id == 20 || on_record == (id == 14),
            "only the lost boundary is on record: {failures:?}"
        );
        mesh
    })
}

/// The mesh's volume over the wall's footprint, in metres.
fn height(mesh: &Mesh, length: f64, unit: f64) -> f64 {
    signed_volume(&mesh.positions, &mesh.indices) / unit.powi(3) / (length * THICKNESS)
}

#[test]
fn a_thin_layer_stays_a_thin_layer() {
    for (length, layers) in [(4.0, [2.0_f64.powi(-18), 6.0e-6]), (60.0, [2.0e-5, 5.5e-5])] {
        for left in layers {
            for unit in UNITS {
                // Upright, upside down, tilted.
                for degrees in [0.0, 180.0, 30.0, 200.0] {
                    let [failed, plane, _] =
                        clipped_walls([0.0; 3], [length, HEIGHT], left, degrees, unit);
                    let what =
                        format!("{length} m wall at {degrees} degrees, unit {unit}, {left} m left");
                    let measured = height(&failed, length, unit);
                    assert!(
                        (measured / left - 1.0).abs() < 0.15,
                        "{what}: {measured} m high"
                    );
                    assert_eq!(
                        failed.positions, plane.positions,
                        "{what}: not what the plane leaves"
                    );
                    assert_eq!(
                        failed.indices, plane.indices,
                        "{what}: not what the plane leaves"
                    );
                }
            }
        }
    }
}

/// On the wall's top or above it the plane would leave nothing, whatever
/// rounding makes of the top: near the origin, 500 m away, at any angle.
#[test]
fn a_plane_that_covers_the_wall_does_not_delete_it() {
    for origin in [[0.0; 3], [517.3, -483.9, 508.7]] {
        for length in [4.0, 60.0] {
            for unit in UNITS {
                for degrees in (0..360).step_by(5).map(f64::from) {
                    for above in [0.0, 1.0e-6, 0.01] {
                        let [failed, ..] =
                            clipped_walls(origin, [length, HEIGHT], -above, degrees, unit);
                        let measured = height(&failed, length, unit);
                        // 500 m out the wall's thickness is rounded by up to 0.03 %.
                        assert!(
                            (measured / HEIGHT - 1.0).abs() < 1e-3,
                            "{length} m wall at {origin:?}, {degrees} degrees, unit {unit}, plane {above} m above: \
                             {measured} m high",
                        );
                    }
                }
            }
        }
    }
}

/// The plane lies on the top of a tilted wall and the boundary is larger than
/// the wall, so nothing is left of it. For about one tilt in seven the kernel
/// leaves one to three triangles instead, too few to pass as a result. That is
/// no reason to bring the whole wall back.
///
/// Not under `csg_topology_gate`, which no shipped build turns on: it rejects
/// these open triangles as a failed cut, and after a failed cut the wall stays
/// whole (1,004 of 2,400 tilted walls, 2 of 4,800 upright or upside down).
/// Whoever makes that gate the default has to solve this first.
#[cfg(not(feature = "csg_topology_gate"))]
#[test]
fn a_covered_tilted_wall_with_its_boundary_does_not_come_back() {
    // This wall came back whole.
    let one = ([4.0, 2.961838106550958], 291.8020057995555);
    let turned = (0..360).step_by(5).map(|d| ([4.0, HEIGHT], f64::from(d)));
    for (size, degrees) in std::iter::once(one).chain(turned) {
        for unit in UNITS {
            let [_, _, bounded] = clipped_walls([0.0; 3], size, 0.0, degrees, unit);
            let measured = height(&bounded, size[0], unit);
            // At most a skin of rounding, open, so this is no exact thickness.
            assert!(
                measured.abs() < 1e-3,
                "{size:?} at {degrees} degrees, unit {unit}: {measured} m high"
            );
        }
    }
}
