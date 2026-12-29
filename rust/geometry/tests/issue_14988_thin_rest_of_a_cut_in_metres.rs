// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14988: in a file in metres a cut that ends up to 0.13 mm before the end
//! of a wall removed the whole wall. The kernel took the two faces for one. The
//! strip between them has to stay, and faces that are flush have to stay flush.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{
    BooleanClippingProcessor, GeometryProcessor, GeometryRouter, Mesh, TessellationQuality,
};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};

/// The size of the wall, with one corner at the origin.
const WALL: [f64; 3] = [4.0, 0.2, 3.0];

/// A box from `lo` to `hi` as extrusion `#id`. It takes the next 11 ids too.
fn solid(id: u32, lo: [f64; 3], hi: [f64; 3]) -> String {
    let [x, y] = [hi[0] - lo[0], hi[1] - lo[1]];
    let n = |k: u32| id + k;
    [
        format!(
            "#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{:?});",
            n(1),
            n(7),
            hi[2] - lo[2]
        ),
        format!(
            "#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});",
            n(1),
            n(2)
        ),
        format!(
            "#{}=IFCPOLYLINE((#{},#{},#{},#{},#{}));",
            n(2),
            n(3),
            n(4),
            n(5),
            n(6),
            n(3)
        ),
        format!(
            "#{}=IFCCARTESIANPOINT((0.,0.));\n#{}=IFCCARTESIANPOINT(({x:?},0.));",
            n(3),
            n(4)
        ),
        format!(
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n#{}=IFCCARTESIANPOINT((0.,{y:?}));",
            n(5),
            n(6)
        ),
        format!("#{}=IFCAXIS2PLACEMENT3D(#{},#3,#4);", n(7), n(8)),
        format!(
            "#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));",
            n(8),
            lo[0],
            lo[1],
            lo[2]
        ),
    ]
    .join("\n")
}

/// The half-space above z = -1, limited to a rectangle around the wall that ends
/// at `right`, as `#40`.
fn bounded_half_space(right: f64) -> String {
    [
        "#40=IFCPOLYGONALBOUNDEDHALFSPACE(#41,.F.,#43,#44);\n#41=IFCPLANE(#42);".to_string(),
        "#42=IFCAXIS2PLACEMENT3D(#49,#3,#4);\n#43=IFCAXIS2PLACEMENT3D(#2,#3,#4);".into(),
        "#44=IFCPOLYLINE((#45,#46,#47,#48,#45));\n#45=IFCCARTESIANPOINT((-1.,-1.));".into(),
        format!("#46=IFCCARTESIANPOINT(({right:?},-1.));\n#47=IFCCARTESIANPOINT(({right:?},1.));"),
        "#48=IFCCARTESIANPOINT((-1.,1.));\n#49=IFCCARTESIANPOINT((0.,0.,-1.));".into(),
    ]
    .join("\n")
}

/// A file in metres with wall `#80`: a box of [`WALL`] minus `cutter`, as `#60`.
fn file(cutter: &str) -> String {
    ifc_lite_testkit::step_file(
        "IFC4",
        &[
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCCARTESIANPOINT((0.,0.,0.));"
                .to_string(),
            "#3=IFCDIRECTION((0.,0.,1.));\n#4=IFCDIRECTION((1.,0.,0.));".into(),
            "#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);\n#6=IFCUNITASSIGNMENT((#1));".into(),
            "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);".into(),
            "#8=IFCPROJECT('0000000000000000000008',$,'p',$,$,$,$,(#7),#6);".into(),
            solid(20, [0.0; 3], WALL),
            cutter.into(),
            "#60=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#40);".into(),
            "#70=IFCSHAPEREPRESENTATION(#7,'Body','CSG',(#60));".into(),
            "#71=IFCPRODUCTDEFINITIONSHAPE($,$,(#70));\n#72=IFCLOCALPLACEMENT($,#5);".into(),
            "#80=IFCWALL('000000000000000000001E',$,'w',$,$,#72,#71,$,$);".into(),
        ],
    )
}

/// The cut itself, before the element is assembled.
fn cut(cutter: &str) -> Mesh {
    let content = file(cutter);
    let mut decoder =
        EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let item = decoder.decode_by_id(60).expect("decode the boolean result");
    BooleanClippingProcessor::new()
        .process(
            &item,
            &mut decoder,
            &IfcSchema::new(),
            TessellationQuality::Medium,
        )
        .expect("process the boolean result")
}

/// The wall as the viewer gets it.
fn wall(cutter: &str) -> Mesh {
    let content = file(cutter);
    let mut decoder =
        EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let wall = decoder.decode_by_id(80).expect("decode the wall");
    GeometryRouter::new()
        .process_element(&wall, &mut decoder)
        .expect("process the wall")
}

/// `mesh` is the closed end of the wall along `axis`, `strip` wide.
fn assert_strip(mesh: &Mesh, axis: usize, strip: f64, what: &str) {
    let what = format!("{what}, strip {strip} m");
    assert!(!mesh.is_empty(), "{what}: the whole wall is gone");
    let exact = strip * WALL[0] * WALL[1] * WALL[2] / WALL[axis];
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    // An f32 step at 4 m is 1.2 % of the thinnest strip here.
    assert!(
        (volume / exact - 1.0).abs() < 0.02,
        "{what}: {volume} m3, exact {exact}"
    );
    let (lo, hi) = bbox(&mesh.positions);
    for k in 0..3 {
        let from = if k == axis { WALL[k] - strip } else { 0.0 };
        assert!(
            (f64::from(lo[k]) - from).abs() < 1e-6,
            "{what}: axis {k} from {}",
            lo[k]
        );
        assert!(
            (f64::from(hi[k]) - WALL[k]).abs() < 1e-6,
            "{what}: axis {k} to {}",
            hi[k]
        );
    }
    assert_eq!(
        open_edges(&mesh.positions, &mesh.indices, Key::Bits),
        0,
        "{what}: open edges"
    );
}

/// A box over all of the wall but for a strip at its end along `axis`.
fn short_box(axis: usize, strip: f64) -> String {
    let mut hi = [5.0, 1.0, 4.0];
    hi[axis] = WALL[axis] - strip;
    solid(40, [-1.0; 3], hi)
}

#[test]
fn a_box_that_ends_just_before_the_end_of_a_wall_leaves_the_strip() {
    for strip in [20e-6, 31e-6, 100e-6, 126e-6] {
        assert_strip(&cut(&short_box(0, strip)), 0, strip, "beside the box");
        assert_strip(&cut(&short_box(2, strip)), 2, strip, "above the box");
    }
}

#[test]
fn a_bounded_half_space_that_ends_just_before_the_end_of_a_wall_leaves_the_strip() {
    for strip in [20e-6, 31e-6, 100e-6, 126e-6] {
        assert_strip(
            &cut(&bounded_half_space(WALL[0] - strip)),
            0,
            strip,
            "beside the half-space",
        );
    }
}

/// The element had no mesh at all. Its cleanup drops triangles lower than 15
/// micrometres, so the strip has to be wider than that.
#[test]
fn the_wall_keeps_the_strip() {
    for strip in [31e-6, 100e-6, 126e-6] {
        assert_strip(&wall(&short_box(0, strip)), 0, strip, "the wall, box");
        assert_strip(
            &wall(&bounded_half_space(WALL[0] - strip)),
            0,
            strip,
            "the wall, half-space",
        );
    }
}

/// Flush or past the end, whatever the rounding: nothing is left.
#[test]
fn a_cut_up_to_the_end_of_a_wall_or_past_it_leaves_nothing() {
    for past in [
        0.0,
        2.0_f64.powi(-22),
        2.0_f64.powi(-20),
        20e-6,
        100e-6,
        0.5,
    ] {
        for (what, cutter) in [
            ("box, length", short_box(0, -past)),
            ("box, height", short_box(2, -past)),
            ("half-space", bounded_half_space(WALL[0] + past)),
        ] {
            assert_eq!(
                cut(&cutter).triangle_count(),
                0,
                "{what}, {past} m past the end"
            );
        }
    }
    // The same end, summed from numbers that f32 rounds.
    for before in [0.1, 0.3, 0.7, 1.3] {
        let mesh = cut(&solid(40, [-before, -1.0, -1.0], [4.0, 1.0, 4.0]));
        assert_eq!(
            mesh.triangle_count(),
            0,
            "box from {before} m before the wall"
        );
    }
}
