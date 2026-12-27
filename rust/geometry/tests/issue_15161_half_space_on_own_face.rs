// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15161: a half-space exactly on a face of the element itself took the
//! material and left that face, a flat sheet without volume. A layer that really
//! rises above the plane has to stay, however far below the clip's tolerance.
//!
//! At 512 m that tolerance is 0.12 mm. One f32 step is 2^-14 m (0.06 mm) above
//! 512 and half of that below, so the direction towards the plane matters. Every
//! case runs as written and upside down.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{BooleanClippingProcessor, GeometryProcessor, Mesh, TessellationQuality};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};

/// An f32 step above 512, and the one below it.
const STEP_ABOVE: f64 = 1.0 / 16384.0;
const STEP_BELOW: f64 = STEP_ABOVE / 2.0;

/// The body `#1`, written by `solid`, minus the half-space at `plane_z`: what
/// lies below it, or above it for `upside_down`.
fn cut(solid: &str, plane_z: f64, upside_down: bool) -> Mesh {
    let agreement = if upside_down { "F" } else { "T" };
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            solid.to_string(),
            format!("#90=IFCCARTESIANPOINT((0.,0.,{plane_z:?}));"),
            "#91=IFCAXIS2PLACEMENT3D(#90,$,$);\n#92=IFCPLANE(#91);".into(),
            format!("#93=IFCHALFSPACESOLID(#92,.{agreement}.);"),
            "#94=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#93);".into(),
        ],
    );
    let mut decoder =
        EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let item = decoder.decode_by_id(94).expect("decode the boolean result");
    BooleanClippingProcessor::new()
        .process(
            &item,
            &mut decoder,
            &IfcSchema::new(),
            TessellationQuality::Medium,
        )
        .expect("process the boolean result")
}

/// A closed ring in the XZ plane, extruded 0.2 along Y.
fn extruded(profile: &[[f64; 2]], unit: f64) -> String {
    let ring: Vec<String> = (0..=profile.len())
        .map(|i| profile[i % profile.len()])
        .map(|[x, z]| format!("({:?},{:?})", x * unit, z * unit))
        .collect();
    [
        format!("#1=IFCEXTRUDEDAREASOLID(#2,#5,#9,{:?});", 0.2 * unit),
        "#2=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#3);\n#3=IFCINDEXEDPOLYCURVE(#4,$,.F.);".into(),
        format!("#4=IFCCARTESIANPOINTLIST2D(({}));", ring.join(",")),
        "#5=IFCAXIS2PLACEMENT3D(#6,#7,#8);\n#6=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#7=IFCDIRECTION((0.,-1.,0.));\n#8=IFCDIRECTION((1.,0.,0.));\n#9=IFCDIRECTION((0.,0.,1.));"
            .into(),
    ]
    .join("\n")
}

/// An upright box: its corners, and the heights where its sides have a ring of
/// vertices, from the bottom to the top.
struct Block<'a>(f64, f64, f64, f64, &'a [f64]);

/// All blocks in one face set, each closed and with its faces outwards.
/// `upside_down` turns them by 180 degrees about the X axis.
fn blocks(blocks: &[Block], upside_down: bool) -> String {
    let (mut points, mut faces) = (Vec::new(), Vec::new());
    let turn = if upside_down { -1.0 } else { 1.0 };
    for &Block(x0, y0, x1, y1, levels) in blocks {
        let first = points.len() + 1;
        for &z in levels {
            for [x, y] in [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] {
                points.push(format!("({x:?},{:?},{:?})", y * turn, z * turn));
            }
        }
        let mut quad = |a: usize, b: usize, c: usize, d: usize| {
            let [a, b, c, d] = [a, b, c, d].map(|i| first + i);
            faces.push(format!("({a},{b},{c}),({a},{c},{d})"));
        };
        quad(0, 3, 2, 1);
        for ring in (0..levels.len() - 1).map(|i| 4 * i) {
            for side in 0..4 {
                let next = (side + 1) % 4;
                quad(ring + side, ring + next, ring + 4 + next, ring + 4 + side);
            }
        }
        let top = 4 * (levels.len() - 1);
        quad(top, top + 1, top + 2, top + 3);
    }
    format!(
        "#1=IFCTRIANGULATEDFACESET(#2,$,$,({}),$);\n#2=IFCCARTESIANPOINTLIST3D(({}));",
        faces.join(","),
        points.join(","),
    )
}

/// `mesh` is one or more closed solids of this volume, from the plane to `high`
/// above it, and nothing in the plane faces the side that was kept.
fn assert_solid(mesh: &Mesh, plane_z: f64, upside_down: bool, high: f64, volume: f64, what: &str) {
    let what = format!("{what}, upside down: {upside_down}");
    let up = if upside_down { -1.0 } else { 1.0 };
    let corner = |i: u32| {
        let at = i as usize * 3;
        [
            mesh.positions[at],
            mesh.positions[at + 1],
            mesh.positions[at + 2],
        ]
    };
    // A triangle that only touches the plane leaves one of no width there, with
    // a corner twice. It is no face.
    let faces: Vec<u32> = mesh
        .indices
        .chunks_exact(3)
        .filter(|t| {
            let [a, b, c] = [corner(t[0]), corner(t[1]), corner(t[2])];
            a != b && b != c && c != a
        })
        .flatten()
        .copied()
        .collect();
    let sheet = faces.chunks_exact(3).filter(|t| {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| corner(i).map(f64::from));
        let facing = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        [a, b, c].iter().all(|p| p[2] == plane_z) && facing * up > 0.0
    });
    assert_eq!(sheet.count(), 0, "{what}: triangles of a flat sheet");

    let (lo, hi) = bbox(&mesh.positions);
    let ends = [lo[2], hi[2]].map(|z| (f64::from(z) - plane_z) * up);
    assert_eq!(ends[0].min(ends[1]), 0.0, "{what}: it starts at the plane");
    assert_eq!(
        ends[0].max(ends[1]),
        high,
        "{what}: its height above the plane"
    );
    let measured = signed_volume(&mesh.positions, &faces);
    assert!(
        (measured - volume).abs() <= 1e-6 * volume,
        "{what}: volume {measured}, exact {volume}"
    );
    assert_eq!(
        open_edges(&mesh.positions, &faces, Key::Bits),
        0,
        "{what}: open edges"
    );
}

/// A block set is cut at `plane_z`; what is left reaches `high` above it.
fn assert_blocks(what: &str, set: &[Block], plane_z: f64, high: f64, volume: f64) {
    for upside_down in [false, true] {
        let plane_z = if upside_down { -plane_z } else { plane_z };
        let mesh = cut(&blocks(set, upside_down), plane_z, upside_down);
        assert_solid(&mesh, plane_z, upside_down, high, volume, what);
    }
}

const WALL: [[f64; 2]; 4] = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]];

#[test]
fn a_half_space_up_to_the_top_of_a_wall_leaves_no_sheet() {
    // Metres, millimetres and feet: in feet the top is rounded to f32.
    for unit in [1.0, 1000.0, 1.0 / 0.3048] {
        let wall = extruded(&WALL, unit);
        for (plane_z, upside_down) in [(3.0 * unit, false), (0.0, true)] {
            let mesh = cut(&wall, plane_z, upside_down);
            assert_eq!(mesh.triangle_count(), 0, "unit {unit}, plane at {plane_z}");
        }
    }
}

#[test]
fn a_block_up_to_a_power_of_two_leaves_no_sheet() {
    for upside_down in [false, true] {
        let block = blocks(&[Block(0.0, 0.0, 1.0, 1.0, &[511.0, 512.0])], upside_down);
        let mesh = cut(
            &block,
            if upside_down { -512.0 } else { 512.0 },
            upside_down,
        );
        assert_eq!(mesh.triangle_count(), 0, "upside down: {upside_down}");
    }
}

#[test]
fn a_cut_along_a_lower_step_leaves_no_sheet_on_the_step() {
    // 0.2 m thick, 3 m high at the right half and 2 m at the left.
    let one = [
        [0.0, 0.0],
        [4.0, 0.0],
        [4.0, 3.0],
        [2.0, 3.0],
        [2.0, 2.0],
        [0.0, 2.0],
    ];
    // 3 m high in the middle, with a step on both sides.
    let two = [
        [0.0, 0.0],
        [4.0, 0.0],
        [4.0, 2.0],
        [3.0, 2.0],
        [3.0, 3.0],
        [1.0, 3.0],
        [1.0, 2.0],
        [0.0, 2.0],
    ];
    for unit in [1.0, 1000.0] {
        for (what, profile) in [("one step", &one[..]), ("two steps", &two[..])] {
            let mesh = cut(&extruded(profile, unit), 2.0 * unit, false);
            assert_solid(
                &mesh,
                2.0 * unit,
                false,
                unit,
                0.4 * unit.powi(3),
                &format!("{what}, unit {unit}"),
            );

            let turned: Vec<_> = profile.iter().rev().map(|[x, z]| [*x, -z]).collect();
            let mesh = cut(&extruded(&turned, unit), -2.0 * unit, true);
            assert_solid(
                &mesh,
                -2.0 * unit,
                true,
                unit,
                0.4 * unit.powi(3),
                &format!("{what}, unit {unit}"),
            );
        }
    }
}

#[test]
fn a_block_beside_one_that_is_cut_leaves_no_sheet() {
    let set = [
        Block(0.0, 0.0, 1.0, 1.0, &[511.0, 512.0]),
        Block(2.0, 0.0, 3.0, 1.0, &[511.0, 513.0]),
    ];
    assert_blocks("beside a block that is cut", &set, 512.0, 1.0, 1.0);
}

/// One f32 step above the plane, half the clip's tolerance.
#[test]
fn a_thin_layer_above_the_plane_stays() {
    let top = 512.0 + STEP_ABOVE;
    for (what, levels) in [
        ("no ring", &[511.0, top][..]),
        ("a ring at the plane", &[511.0, 512.0, top][..]),
    ] {
        let layer = || Block(0.0, 0.0, 1.0, 1.0, levels);
        assert_blocks(
            &format!("{what}, alone"),
            &[layer()],
            512.0,
            STEP_ABOVE,
            STEP_ABOVE,
        );
        let beside = [layer(), Block(2.0, 0.0, 3.0, 1.0, &[511.0, 513.0])];
        assert_blocks(
            &format!("{what}, beside a cut block"),
            &beside,
            512.0,
            1.0,
            1.0 + STEP_ABOVE,
        );
    }
}

#[test]
fn a_thin_layer_that_touches_a_corner_of_a_deep_block_stays() {
    let layer = [512.0, 512.0 + STEP_ABOVE];
    for (what, bottom) in [("1 m deep", 511.0), ("512 m deep", 0.0)] {
        let depth = [bottom, 512.0];
        let deep = || Block(0.0, 0.0, 1.0, 1.0, &depth);
        let beside = [deep(), Block(1.0, 1.0, 2.0, 2.0, &layer)];
        assert_blocks(
            &format!("{what}, beside the corner"),
            &beside,
            512.0,
            STEP_ABOVE,
            STEP_ABOVE,
        );
        let on_top = [deep(), Block(0.0, 0.0, 0.5, 0.5, &layer)];
        assert_blocks(
            &format!("{what}, on the corner"),
            &on_top,
            512.0,
            STEP_ABOVE,
            0.25 * STEP_ABOVE,
        );
    }
}

/// The f32 step towards the plane halves below a power of two and does not above.
#[test]
fn a_layer_of_one_step_at_a_power_of_two_stays() {
    let below = [Block(0.0, 0.0, 1.0, 1.0, &[511.0, 512.0])];
    assert_blocks(
        "one step below 512",
        &below,
        512.0 - STEP_BELOW,
        STEP_BELOW,
        STEP_BELOW,
    );
    // The kept end is the one nearer to zero, so the step towards the plane is the wider one.
    let above = [Block(0.0, 0.0, 1.0, 1.0, &[-513.0, -512.0])];
    assert_blocks(
        "one step above 512",
        &above,
        -512.0 - STEP_ABOVE,
        STEP_ABOVE,
        STEP_ABOVE,
    );
}

/// A closed box thinner than the clip's tolerance goes when it is all behind the
/// plane, on the plane or one step away from it.
#[test]
fn a_thin_block_behind_the_plane_leaves_nothing() {
    for levels in [
        [512.0 - STEP_BELOW, 512.0],
        [512.0 - 2.0 * STEP_BELOW, 512.0 - STEP_BELOW],
    ] {
        for upside_down in [false, true] {
            let plane_z = if upside_down { -512.0 } else { 512.0 };
            let block = blocks(&[Block(0.0, 0.0, 1.0, 1.0, &levels)], upside_down);
            let mesh = cut(&block, plane_z, upside_down);
            assert_eq!(
                mesh.triangle_count(),
                0,
                "{levels:?}, upside down: {upside_down}"
            );
        }
        let beside = [
            Block(0.0, 0.0, 1.0, 1.0, &levels),
            Block(2.0, 0.0, 3.0, 1.0, &[511.0, 513.0]),
        ];
        assert_blocks("a thin block beside a cut one", &beside, 512.0, 1.0, 1.0);
    }
}

/// An open sheet has no material that could go. In the plane, or closer to it
/// than the clip's tolerance, it stays.
#[test]
fn an_open_sheet_in_the_plane_stays() {
    for z in [512.0, 512.0 - STEP_BELOW] {
        for upside_down in [false, true] {
            let [z, plane_z] = [z, 512.0].map(|z| if upside_down { -z } else { z });
            let sheet = format!(
                "#1=IFCTRIANGULATEDFACESET(#2,$,$,((1,2,3),(1,3,4)),$);\n\
                 #2=IFCCARTESIANPOINTLIST3D(((0.,0.,{z:?}),(1.,0.,{z:?}),(1.,1.,{z:?}),(0.,1.,{z:?})));"
            );
            let mesh = cut(&sheet, plane_z, upside_down);
            let (lo, hi) = bbox(&mesh.positions);
            let size = [0, 1].map(|axis| hi[axis] - lo[axis]);
            assert!(
                mesh.triangle_count() >= 2,
                "z {z}, upside down: {upside_down}"
            );
            assert_eq!(size, [1.0, 1.0], "z {z}, upside down: {upside_down}");
        }
    }
}

/// The cap welds on 1e-5 of the diagonal of what is left. Beside a wide part that
/// is more than a layer of one step, which must not be pressed flat for it.
#[test]
fn a_thin_layer_beside_a_wide_part_stays() {
    let layer = [512.0, 512.0 + STEP_ABOVE];
    for (what, bottom) in [("1 m deep", 511.0), ("512 m deep", 0.0)] {
        // The layer is the wide part itself, and nothing is cut open.
        let depth = [bottom, 512.0];
        let set = [
            Block(0.0, 0.0, 1.0, 1.0, &depth),
            Block(1.0, 1.0, 33.0, 2.0, &layer),
        ];
        assert_blocks(
            &format!("a wide layer, {what}"),
            &set,
            512.0,
            STEP_ABOVE,
            32.0 * STEP_ABOVE,
        );
    }
    for width in [10.0, 40.0] {
        // One block ends on the plane, a wide one is cut and capped.
        for (what, levels) in [
            ("on the plane", &layer[..]),
            ("through the plane", &[511.0, 512.0 + STEP_ABOVE][..]),
        ] {
            let set = [
                Block(0.0, 0.0, 1.0, 1.0, levels),
                Block(2.0, 0.0, 3.0, 1.0, &[511.0, 512.0]),
                Block(4.0, 0.0, 4.0 + width, 1.0, &[511.0, 513.0]),
            ];
            assert_blocks(
                &format!("a layer {what}, {width} m beside it"),
                &set,
                512.0,
                1.0,
                width + STEP_ABOVE,
            );
        }
    }
}
