// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15208: an extruded solid whose profile lies far from its own origin
//! and is moved back by `Position` must not inherit the coarse `f32` rounding
//! steps of the unshifted profile frame.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    BoolFailureReason, BooleanClippingProcessor, ExtrudedAreaSolidProcessor,
    ExtrudedAreaSolidTaperedProcessor, GeometryProcessor, Mesh, TessellationQuality,
};
use ifc_lite_testkit::mesh::signed_volume;

const LENGTH: f64 = 4.0;
const THICKNESS: f64 = 0.2;
const HEIGHT: f64 = 3.1;
const UNITS: [f64; 2] = [1.0, 1000.0];

fn real(v: f64) -> String {
    format!("{v:.15}")
}

fn triple(v: [f64; 3]) -> String {
    v.map(real).join(",")
}

fn x_bounds(mesh: &Mesh) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    for p in mesh.positions.chunks_exact(3) {
        let x = f64::from(p[0]);
        min_x = min_x.min(x);
        max_x = max_x.max(x);
    }
    (min_x, max_x)
}

fn process_extrusion(content: &str, id: u32) -> Mesh {
    let mut decoder =
        EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
    let item = decoder.decode_by_id(id).expect("decode extrusion");
    ExtrudedAreaSolidProcessor::new(IfcSchema::new())
        .process(
            &item,
            &mut decoder,
            &IfcSchema::new(),
            TessellationQuality::Medium,
        )
        .expect("process extrusion")
}

#[test]
fn far_profile_moved_back_to_origin_keeps_local_precision() {
    let shift = 1.0e-4;
    let half = LENGTH * 0.5;
    for offset in [129.0, 500.0, 5000.0] {
        let ring: Vec<String> = [
            (offset - half + shift, 0.0),
            (offset + half + shift, 0.0),
            (offset + half + shift, THICKNESS),
            (offset - half + shift, THICKNESS),
            (offset - half + shift, 0.0),
        ]
        .iter()
        .map(|(x, y)| format!("({},{})", real(*x), real(*y)))
        .collect();
        let content = ifc_lite_testkit::step_file(
            "IFC4",
            &[
                format!(
                    "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                    ring.join(",")
                ),
                "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
                format!("#4=IFCCARTESIANPOINT(({},0.,0.));", real(-offset)),
                "#5=IFCAXIS2PLACEMENT3D(#4,$,$);".into(),
                "#6=IFCDIRECTION((0.,0.,1.));".into(),
                format!("#7=IFCEXTRUDEDAREASOLID(#3,#5,#6,{});", real(HEIGHT)),
            ],
        );
        let mesh = process_extrusion(&content, 7);
        let (min_x, max_x) = x_bounds(&mesh);
        let want_min = -half + shift;
        let want_max = half + shift;
        assert!(
            (min_x - want_min).abs() < 1.0e-6,
            "offset {offset}: min_x {min_x} != {want_min}"
        );
        assert!(
            (max_x - want_max).abs() < 1.0e-6,
            "offset {offset}: max_x {max_x} != {want_max}"
        );
        let vol = signed_volume(&mesh.positions, &mesh.indices);
        let want_vol = LENGTH * THICKNESS * HEIGHT;
        assert!(
            (vol - want_vol).abs() < 1.0e-4,
            "offset {offset}: volume {vol} != {want_vol}"
        );
    }
}

/// Exact scenario from #15208: a 4 x 0.2 x 3.1 m wall whose profile lies
/// ~50 / 500 / 5000 m from its own origin (at non-f32-exact fractional centres
/// so an un-centred profile rounds the far end outward past `leaves_a_solid`'s
/// `own` bound before `Position` cancels the offset), clipped by a
/// boundary-less `IfcPolygonalBoundedHalfSpace` whose plane lies directly on
/// the wall's end face across 72 angles in metres and millimetres.
/// The failed bounded cut must keep the whole wall, never a skin of rounding.
#[test]
fn failed_bounded_cut_on_end_face_leaves_no_skin_when_profile_is_far_from_origin() {
    let half = LENGTH * 0.5;
    let want_vol = LENGTH * THICKNESS * HEIGHT;
    for offset in [50.0003, 500.0003, 5000.0003] {
        for unit in UNITS {
            for degrees in (0..360).step_by(5).map(f64::from) {
                let (sin, cos) = degrees.to_radians().sin_cos();
                let (axis, along) = ([sin, 0.0, cos], [cos, 0.0, -sin]);
                let ring: Vec<String> = [
                    (offset - half, 0.0),
                    (offset + half, 0.0),
                    (offset + half, THICKNESS),
                    (offset - half, THICKNESS),
                    (offset - half, 0.0),
                ]
                .iter()
                .map(|(x, y)| format!("({},{})", real(x * unit), real(y * unit)))
                .collect();
                let loc = [0, 1, 2].map(|k| -offset * along[k] * unit);
                let end_face = [0, 1, 2].map(|k| half * along[k] * unit);
                let content = ifc_lite_testkit::step_file(
                    "IFC4",
                    &[
                        format!(
                            "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                            ring.join(",")
                        ),
                        "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
                        format!("#4=IFCCARTESIANPOINT(({}));", triple(loc)),
                        format!(
                            "#5=IFCDIRECTION(({}));\n#6=IFCDIRECTION(({}));",
                            triple(axis),
                            triple(along)
                        ),
                        "#7=IFCAXIS2PLACEMENT3D(#4,#5,#6);\n#8=IFCDIRECTION((0.,0.,1.));".into(),
                        format!("#9=IFCEXTRUDEDAREASOLID(#3,#7,#8,{});", real(HEIGHT * unit)),
                        format!("#10=IFCCARTESIANPOINT(({}));", triple(end_face)),
                        "#11=IFCPLANE(#12);\n#12=IFCAXIS2PLACEMENT3D(#10,#6,#5);".into(),
                        "#13=IFCPOLYGONALBOUNDEDHALFSPACE(#11,.T.,#7,$);".into(),
                        "#14=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#9,#13);".into(),
                    ],
                );
                let mut decoder = EntityDecoder::with_index(
                    &content,
                    ifc_lite_core::build_entity_index(&content),
                );
                let item = decoder.decode_by_id(14).expect("decode clipping result");
                let boolean = BooleanClippingProcessor::new();
                let mesh = boolean
                    .process(
                        &item,
                        &mut decoder,
                        &IfcSchema::new(),
                        TessellationQuality::Medium,
                    )
                    .expect("process clipping result");
                let failures = boolean.take_failures();
                assert!(
                    failures
                        .iter()
                        .any(|f| f.reason == BoolFailureReason::PolygonalBoundedHalfSpaceFallback),
                    "missing boundary must be on record: {failures:?}"
                );
                let vol = signed_volume(&mesh.positions, &mesh.indices) / unit.powi(3);
                assert!(
                    (vol / want_vol - 1.0).abs() < 1.0e-3,
                    "offset {offset} m, unit {unit}, {degrees} deg: volume {vol} m^3 (expected {want_vol})"
                );
            }
        }
    }
}

#[test]
fn far_oblique_extrusion_moved_back_preserves_precision_and_volume() {
    let offset = 5000.0;
    let shift = 1.0e-4;
    let half = LENGTH * 0.5;
    let ring: Vec<String> = [
        (offset - half + shift, 0.0),
        (offset + half + shift, 0.0),
        (offset + half + shift, THICKNESS),
        (offset - half + shift, THICKNESS),
        (offset - half + shift, 0.0),
    ]
    .iter()
    .map(|(x, y)| format!("({},{})", real(*x), real(*y)))
    .collect();
    for dir in ["(0.,3.,4.)", "(0.,3.,-4.)"] {
        let content = ifc_lite_testkit::step_file(
            "IFC4",
            &[
                format!(
                    "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                    ring.join(",")
                ),
                "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
                format!("#4=IFCCARTESIANPOINT(({},0.,0.));", real(-offset)),
                "#5=IFCAXIS2PLACEMENT3D(#4,$,$);".into(),
                format!("#6=IFCDIRECTION({dir});"),
                "#7=IFCEXTRUDEDAREASOLID(#3,#5,#6,5.);".into(),
            ],
        );
        let mesh = process_extrusion(&content, 7);
        let (min_x, max_x) = x_bounds(&mesh);
        assert!(
            (min_x - (-half + shift)).abs() < 1.0e-5,
            "dir {dir}: min_x {min_x}"
        );
        assert!(
            (max_x - (half + shift)).abs() < 1.0e-5,
            "dir {dir}: max_x {max_x}"
        );
        let vol = signed_volume(&mesh.positions, &mesh.indices);
        let want_vol = LENGTH * THICKNESS * 4.0;
        assert!(
            (vol - want_vol).abs() < 1.0e-4,
            "dir {dir}: volume {vol} != {want_vol}"
        );
    }
}

#[test]
fn far_tapered_extrusion_moved_back_preserves_precision() {
    let offset = 5000.0;
    let shift = 1.0e-4;
    let poly = |hx: f64, hy: f64| -> String {
        [
            (offset - hx + shift, -hy),
            (offset + hx + shift, -hy),
            (offset + hx + shift, hy),
            (offset - hx + shift, hy),
            (offset - hx + shift, -hy),
        ]
        .iter()
        .map(|(x, y)| format!("({},{})", real(*x), real(*y)))
        .collect::<Vec<_>>()
        .join(",")
    };
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            format!(
                "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                poly(2.0, 1.0)
            ),
            "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
            format!(
                "#4=IFCINDEXEDPOLYCURVE(#5,$,.F.);\n#5=IFCCARTESIANPOINTLIST2D(({}));",
                poly(1.0, 0.5)
            ),
            "#6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#4);".into(),
            format!("#7=IFCCARTESIANPOINT(({},0.,0.));", real(-offset)),
            "#8=IFCAXIS2PLACEMENT3D(#7,$,$);".into(),
            "#9=IFCDIRECTION((0.,0.,1.));".into(),
            "#10=IFCEXTRUDEDAREASOLIDTAPERED(#3,#8,#9,3.,#6);".into(),
        ],
    );
    let mut decoder =
        EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let item = decoder.decode_by_id(10).expect("decode tapered extrusion");
    let mesh = ExtrudedAreaSolidTaperedProcessor::new(IfcSchema::new())
        .process(
            &item,
            &mut decoder,
            &IfcSchema::new(),
            TessellationQuality::Medium,
        )
        .expect("process tapered extrusion");
    let (min_x, max_x) = x_bounds(&mesh);
    assert!(
        (min_x - (-2.0 + shift)).abs() < 1.0e-5,
        "tapered min_x {min_x}"
    );
    assert!(
        (max_x - (2.0 + shift)).abs() < 1.0e-5,
        "tapered max_x {max_x}"
    );
    // Frustum volume: h/3 * (A1 + A2 + sqrt(A1*A2)) = 3/3 * (8 + 2 + 4) = 14.
    let vol = signed_volume(&mesh.positions, &mesh.indices);
    assert!((vol - 14.0).abs() < 1.0e-3, "tapered volume {vol} != 14.0");
}

#[test]
fn far_profile_without_position_still_evaluates_correctly() {
    let offset = 5000.0;
    let half = LENGTH * 0.5;
    let ring: Vec<String> = [
        (offset - half, 0.0),
        (offset + half, 0.0),
        (offset + half, THICKNESS),
        (offset - half, THICKNESS),
        (offset - half, 0.0),
    ]
    .iter()
    .map(|(x, y)| format!("({},{})", real(*x), real(*y)))
    .collect();
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            format!(
                "#1=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));",
                ring.join(",")
            ),
            "#3=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#1);".into(),
            "#4=IFCDIRECTION((0.,0.,1.));".into(),
            "#5=IFCEXTRUDEDAREASOLID(#3,$,#4,3.);".into(),
        ],
    );
    let mesh = process_extrusion(&content, 5);
    let (min_x, max_x) = x_bounds(&mesh);
    assert!((min_x - (offset - half)).abs() < 1.0e-2, "min_x {min_x}");
    assert!((max_x - (offset + half)).abs() < 1.0e-2, "max_x {max_x}");
    let vol = signed_volume(&mesh.positions, &mesh.indices);
    let want_vol = LENGTH * THICKNESS * 3.0;
    assert!(
        (vol - want_vol).abs() < 1.0e-2,
        "volume {vol} != {want_vol}"
    );
}
