// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #15161: a half-space exactly on a face of the element itself took the
//! material and left that face, a flat sheet without volume. A layer that really
//! rises above the plane has to stay, however far below the clip's tolerance.
//!
//! At 512 m that tolerance is 0.12 mm. One f32 step is 2^-14 m (0.06 mm) above
//! 512 and half of that below, so the direction towards the plane matters.
//! The step cases also run upside down.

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
    cut_along(
        solid,
        plane_z,
        agreement,
        "#91=IFCAXIS2PLACEMENT3D(#90,$,$);",
    )
}

fn sloping_cut(solid: &str, rise: u32) -> Mesh {
    let axis = format!(
        "#87=IFCDIRECTION((1.,0.,{rise}.));\n#88=IFCDIRECTION((0.,1.,0.));\n#91=IFCAXIS2PLACEMENT3D(#90,#87,#88);"
    );
    cut_along(solid, 3., "T", &axis)
}

fn cut_along(solid: &str, plane_z: f64, agreement: &str, axis: &str) -> Mesh {
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            solid.to_string(),
            format!("#90=IFCCARTESIANPOINT((0.,0.,{plane_z:?}));"),
            format!("{axis}\n#92=IFCPLANE(#91);"),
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
    shells(blocks, upside_down, None)
}

fn shells(blocks: &[Block], upside_down: bool, cavity: Option<usize>) -> String {
    let (mut points, mut faces) = (Vec::new(), Vec::new());
    let turn = if upside_down { -1.0 } else { 1.0 };
    for (index, &Block(x0, y0, x1, y1, levels)) in blocks.iter().enumerate() {
        let first = points.len() + 1;
        for &z in levels {
            for [x, y] in [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] {
                points.push(format!("({x:?},{:?},{:?})", y * turn, z * turn));
            }
        }
        let mut quad = |a: usize, b: usize, c: usize, d: usize| {
            let [a, b, c, d] = [a, b, c, d].map(|i| first + i);
            let (b, d) = if cavity == Some(index) {
                (d, b)
            } else {
                (b, d)
            };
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

// #15161. All three levels fit inside the clip band. Keeping the entire
// block would leave 1.5 times the upper volume or 3 times the lower one.
#[test]
fn a_thin_block_straddling_the_plane_keeps_only_the_requested_side() {
    let (low, high) = (512.0 - STEP_BELOW, 512.0 + STEP_ABOVE);
    for levels in [&[low, 512.0, high][..], &[low, high][..]] {
        let body = blocks(&[Block(0.0, 0.0, 1.0, 1.0, levels)], false);
        for (inverted, height) in [(false, STEP_ABOVE), (true, STEP_BELOW)] {
            let mesh = cut(&body, 512.0, inverted);
            assert_solid(&mesh, 512.0, inverted, height, height, "thin crossing");
        }
    }
}

// #15161. A plane within rounding of the end face should not split the walls.
#[test]
fn rounding_near_an_end_face_does_not_split_a_thin_block() {
    for (inverted, levels, step) in [
        (false, [512.0, 512.0 + STEP_ABOVE], STEP_ABOVE),
        (true, [512.0 - STEP_BELOW, 512.0], -STEP_BELOW),
    ] {
        let body = blocks(&[Block(0.0, 0.0, 1.0, 1.0, &levels)], false);
        let mesh = cut(&body, 512.0 + step / 4.0, inverted);
        assert_solid(&mesh, 512.0, inverted, step.abs(), step.abs(), "rounded face");
        assert_eq!(mesh.triangle_count(), 12, "six unsplit quads");
    }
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

/// One face set containing a sheet, a box and optionally a thin block that
/// lies wholly on the removed side but inside the clip tolerance (#15161).
fn mixed_cut(z: f64, reversed: bool, [lo, hi]: [f64; 2], thin: bool) -> Mesh {
    cut_with_sheet([z; 4], reversed, [lo, hi], thin.then_some(4.0))
}

fn cut_with_sheet(z: [f64; 4], reversed: bool, levels: [f64; 2], thin_start: Option<f64>) -> Mesh {
    cut(
        &sheet_and_boxes(z, reversed, levels, thin_start),
        512.0,
        false,
    )
}

fn sheet_and_boxes(
    [a, b, c, d]: [f64; 4],
    reversed: bool,
    [lo, hi]: [f64; 2],
    thin_start: Option<f64>,
) -> String {
    let sheet = if reversed {
        "(1,3,2),(1,4,3)"
    } else {
        "(1,2,3),(1,3,4)"
    };
    let (extra_faces, extra_points) = if let Some(x) = thin_start {
        let end = x + 1.0;
        let bottom = 512.0 - STEP_BELOW;
        (
            ",(13,16,15),(13,15,14),(13,14,18),(13,18,17),(14,15,19),(14,19,18),\
             (15,16,20),(15,20,19),(16,13,17),(16,17,20),(17,18,19),(17,19,20)",
            format!(
                ",({x:?},0.,{bottom:?}),({end:?},0.,{bottom:?}),({end:?},1.,{bottom:?}),({x:?},1.,{bottom:?}),\
                     ({x:?},0.,512.),({end:?},0.,512.),({end:?},1.,512.),({x:?},1.,512.)"
            ),
        )
    } else {
        ("", String::new())
    };
    format!(
        "#1=IFCTRIANGULATEDFACESET(#2,$,$,({sheet},\
         (5,8,7),(5,7,6),(5,6,10),(5,10,9),(6,7,11),(6,11,10),\
         (7,8,12),(7,12,11),(8,5,9),(8,9,12),(9,10,11),(9,11,12){extra_faces}),$);\n\
         #2=IFCCARTESIANPOINTLIST3D(((0.,0.,{a:?}),(1.,0.,{b:?}),(1.,1.,{c:?}),(0.,1.,{d:?}),\
         (2.,0.,{lo:?}),(3.,0.,{lo:?}),(3.,1.,{lo:?}),(2.,1.,{lo:?}),\
         (2.,0.,{hi:?}),(3.,0.,{hi:?}),(3.,1.,{hi:?}),(2.,1.,{hi:?}){extra_points}));"
    )
}

/// Check the original two triangles, allowing cyclic vertex rotations but
/// neither reversed winding nor a second, coincident cap. Return the box indices.
fn check_sheet(mesh: &Mesh, z: f64, reversed: bool) -> Vec<u32> {
    let corners = mesh.positions.as_chunks::<3>().0;
    let square = [[0., 0., z], [1., 0., z], [1., 1., z], [0., 1., z]];
    let mut sheet = Vec::new();
    let mut solid = Vec::new();
    for &face in mesh.indices.as_chunks::<3>().0 {
        let points = face.map(|i| corners[i as usize].map(f64::from));
        assert!(points.iter().all(|p| p[0] < 4.0), "retained the thin block");
        if points.iter().all(|p| p[0] >= 2.0) {
            solid.extend(face);
        } else {
            let mut ids =
                points.map(|p| square.iter().position(|&q| p == q).expect("sheet corner"));
            let start = ids.iter().position(|&id| id == 0).expect("square origin");
            ids.rotate_left(start);
            sheet.push(ids);
        }
    }
    sheet.sort_unstable();
    let expected = if reversed {
        [[0, 2, 1], [0, 3, 2]]
    } else {
        [[0, 1, 2], [0, 2, 3]]
    };
    assert_eq!(sheet, expected, "original sheet, no extra cap at {z}");
    solid
}

#[test]
fn an_open_sheet_in_the_plane_stays_beside_a_closed_box() {
    for z in [512.0, 512.0 - STEP_BELOW] {
        let mesh = mixed_cut(z, false, [513.0, 514.0], false);
        let solid = check_sheet(&mesh, z, false);
        assert_eq!(solid.len(), 12 * 3);
        assert_eq!(open_edges(&mesh.positions, &solid, Key::Bits), 0);
        assert_eq!(signed_volume(&mesh.positions, &solid), 1.0);
    }
}

#[test]
fn an_open_sheet_does_not_save_a_thin_block_behind_the_plane() {
    for reversed in [false, true] {
        let mesh = mixed_cut(512.0, reversed, [513.0, 514.0], true);
        let solid = check_sheet(&mesh, 512.0, reversed);
        assert_eq!(mesh.triangle_count(), 14);
        assert_eq!(open_edges(&mesh.positions, &solid, Key::Bits), 0);
        assert_eq!(signed_volume(&mesh.positions, &solid), 1.0);
    }
}

#[test]
fn only_the_crossing_box_gets_a_cap_beside_an_open_sheet() {
    for reversed in [false, true] {
        for top in [514.0, 513.0] {
            let mut mesh = mixed_cut(512.0, reversed, [511.0, top], false);
            mesh.indices = check_sheet(&mesh, 512.0, reversed);
            let height = top - 512.0;
            assert_solid(&mesh, 512.0, false, height, height, "unit footprint box");
        }
    }
}

#[test]
fn a_shared_sheet_edge_does_not_keep_the_removed_block() {
    // #15161: the edge at x=1, z=512 occurs once on the sheet and twice on the block.
    for reversed in [false, true] {
        let mesh = cut_with_sheet([512.0; 4], reversed, [513.0, 514.0], Some(1.0));
        assert_eq!(mesh.triangle_count(), 14);
        let corners = mesh.positions.as_chunks::<3>().0;
        assert!(mesh
            .indices
            .iter()
            .all(|&i| corners[i as usize][2] >= 512.0));
        let solid = check_sheet(&mesh, 512.0, reversed);
        assert_eq!(open_edges(&mesh.positions, &solid, Key::Bits), 0);
        assert_eq!(signed_volume(&mesh.positions, &solid), 1.0);
    }
}

#[test]
fn a_crossing_sheet_does_not_restore_the_removed_block() {
    // #15161: neither triangle has a vertex in the band. Clipping the sheet
    // leaves a quad and a triangle, with an open chain along the cut.
    for reversed in [false, true] {
        let mesh = cut_with_sheet(
            [511.0, 513.0, 513.0, 511.0],
            reversed,
            [513.0, 514.0],
            Some(4.0),
        );
        assert_eq!(mesh.triangle_count(), 15);
        let corners = mesh.positions.as_chunks::<3>().0;
        assert!(corners.iter().all(|p| p[0] < 4.0 && p[2] >= 512.0));
        let mut solid = Vec::new();
        for &face in mesh.indices.as_chunks::<3>().0 {
            let points = face.map(|i| corners[i as usize]);
            if points.iter().all(|p| p[0] >= 2.0) {
                solid.extend(face);
            } else {
                assert!(points.iter().all(|p| (0.5..=1.0).contains(&p[0])));
                assert!(points.iter().any(|p| p[2] == 513.0));
                assert!(points.iter().any(|p| p[2] == 512.0));
            }
        }
        assert_eq!(solid.len(), 12 * 3);
        assert_eq!(open_edges(&mesh.positions, &solid, Key::Bits), 0);
        assert_eq!(signed_volume(&mesh.positions, &solid), 1.0);
    }
}

// #15161: the side has one edge where the top uses two opposite half edges.
#[test]
fn a_subdivided_top_does_not_turn_a_covered_block_into_a_sheet() {
    let body = blocks(
        &[
            Block(2., 0., 3., 1., &[513., 514.]),
            Block(4., 0., 5., 1., &[512. - STEP_BELOW, 512.]),
        ],
        false,
    )
    .replace("(13,14,15)", "(13,17,15),(17,14,15)")
    .replace("));", ",(4.5,0.,512.)));");
    let mesh = cut(&body, 512., false);
    assert_eq!(mesh.triangle_count(), 12);
    assert!(mesh.positions.chunks_exact(3).all(|p| p[0] < 4.));
    assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0);
}

// #15161: all three edges of the internal fin are box diagonals used three times.
#[test]
fn a_fin_does_not_veto_removal_in_another_component() {
    let body = sheet_and_boxes([512.; 4], false, [513., 514.], Some(4.))
        .replace("(6,7,11),(6,11,10)", "(6,7,10),(7,11,10),(5,7,10)");
    let mesh = cut(&body, 512., false);
    assert_eq!(mesh.triangle_count(), 15);
    assert!(mesh.positions.chunks_exact(3).all(|p| p[0] < 4.));
    let high = check_sheet(&mesh, 512., false);
    let corners = mesh.positions.as_chunks::<3>().0;
    let fin = [[2., 0., 513.], [3., 1., 513.], [3., 0., 514.]];
    let mut shell = Vec::new();
    for &face in high.as_chunks::<3>().0 {
        let points = face.map(|i| corners[i as usize]);
        if !points.iter().all(|p| fin.contains(p)) {
            shell.extend(face);
        }
    }
    assert_eq!(shell.len(), 12 * 3);
    assert_eq!(open_edges(&mesh.positions, &shell, Key::Bits), 0);
    assert_eq!(signed_volume(&mesh.positions, &shell), 1.);
}

#[test]
fn a_subdivided_vertical_edge_keeps_the_cut_cap_and_loses_the_covered_top() {
    // #15161: split the front but leave the adjacent side's 1-5 edge whole.
    for beside in [false, true] {
        let mut set = vec![Block(0., 0., 1., 1., &[0., 3.])];
        if beside {
            set.push(Block(2., 0., 3., 1., &[0., 3.]));
        }
        let m = 4 * 2 * set.len() + 1;
        let body = blocks(&set, false)
            .replace("(1,2,6),(1,6,5)", &format!("(1,2,{m}),(2,6,{m}),(6,5,{m})"))
            .replace("));", ",(0.,0.,1.)));");
        assert_solid(
            &cut(&body, 2., false),
            2.,
            false,
            1.,
            set.len() as f64,
            "T-junction",
        );
        assert_eq!(cut(&body, 3., false).triangle_count(), 0);
    }
}

#[test]
fn a_box_open_below_the_cut_still_gets_its_new_cap() {
    // #15161: the missing bottom is discarded. The new section must close
    // both on an ordinary cut and with another block ending on the plane.
    for beside in [false, true] {
        let mut set = vec![Block(0., 0., 1., 1., &[0., 3.])];
        if beside {
            set.push(Block(2., 0., 3., 1., &[0., 2.]));
        }
        let body = blocks(&set, false).replace("(1,4,3),(1,3,2),", "");
        assert_solid(&cut(&body, 2., false), 2., false, 1., 1., "open bottom");
    }
}

// #15161: the two section loops must be triangulated as one annulus.
#[test]
fn hollow_sections_keep_the_cavity_open() {
    for inverted in [false, true] {
        // The two missing bottoms lie wholly below the cut. Opening either
        // input shell there must leave the same joint cut and cap.
        for (z, step, missing) in [
            (2., false, None),
            (2., false, Some("(1,4,3),(1,3,2),")),
            (2., false, Some("(9,10,11),(9,11,12),")),
            (2., true, None),
            (1., false, None),
        ] {
            let outer = if step {
                &[0., 2., 3.][..]
            } else {
                &[0., 3.][..]
            };
            let mut set = vec![
                Block(0., 0., 4., 4., outer),
                Block(1., 1., 3., 3., &[1., 2.5]),
            ];
            if step {
                set.push(Block(4., 0., 5., 4., &[0., 2.]));
            } else if z == 2. {
                set.push(Block(6., 0., 7., 1., &[0., 2.]));
            }
            let mut body = shells(&set, inverted, Some(1));
            if let Some(bottom) = missing {
                assert!(body.contains(bottom));
                body = body.replace(bottom, "");
            }
            if step {
                // Join the low step to the shell without an internal wall.
                body = body
                    .replace("(2,3,7),(2,7,6),", "")
                    .replace("(24,21,25),(24,25,28),", "");
            }
            let plane = if inverted { -z } else { z };
            let mesh = cut(&body, plane, inverted);
            assert_solid(
                &mesh,
                plane,
                inverted,
                3. - z,
                16. * (3. - z) - 4. * (2.5 - z),
                "hollow section",
            );
            let points = mesh.positions.as_chunks::<3>().0;
            let mut area = 0.;
            for &face in mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = face.map(|i| points[i as usize].map(f64::from));
                if [a, b, c].iter().all(|p| p[2] == plane) {
                    area +=
                        ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() / 2.;
                    let x = (a[0] + b[0] + c[0]) / 3.;
                    let y = (a[1] + b[1] + c[1]).abs() / 3.;
                    assert!(!(x > 1. && x < 3. && y > 1. && y < 3.), "lid in cavity");
                }
            }
            assert!(
                (area - 12.).abs() < f64::from(f32::EPSILON) * 12.,
                "cap area {area}"
            );
        }
    }
}

#[test]
fn a_shared_subdivided_edge_keeps_only_the_sheet_and_high_box() {
    for reversed in [false, true] {
        let body = sheet_and_boxes([512.; 4], reversed, [513., 514.], Some(1.))
            .replace("(17,19,20)", "(17,19,21),(21,19,20)")
            .replace("));", ",(1.,0.5,512.)));");
        let mesh = cut(&body, 512., false);
        assert_eq!(mesh.triangle_count(), 14);
        assert!(mesh.positions.chunks_exact(3).all(|p| p[2] >= 512.));
        let solid = check_sheet(&mesh, 512., reversed);
        assert_eq!(open_edges(&mesh.positions, &solid, Key::Bits), 0);
        assert_eq!(signed_volume(&mesh.positions, &solid), 1.);
    }
}

// Reverse chains 5-9-1 and 1-10-5 split at different heights. Exercise
// all four seam uses in every order through the public processor. The
// shallow case cannot pass by relying on the deep-host shortcut.
#[test]
fn staggered_subdivisions_are_independent_of_face_order() {
    let seam = ["(1,2,9)", "(6,5,9)", "(4,1,10)", "(4,10,5)"];
    let mut orders = 0;
    for a in 0..4 {
        for b in 0..4 {
            for c in 0..4 {
                if a == b || a == c || b == c {
                    continue;
                }
                let d = 6 - a - b - c;
                orders += 1;
                let faces = [a, b, c, d].map(|i| seam[i]).join(",");
                for (top, step) in [(3., 1.), (512., STEP_BELOW)] {
                    let body = blocks(&[Block(0., 0., 1., 1., &[top - 3. * step, top])], false)
                        .replace("(1,2,6),(1,6,5)", &format!("(2,6,9),{faces}"))
                        .replace("(4,1,5),", "")
                        .replace(
                            "));",
                            &format!(",(0.,0.,{:?}),(0.,0.,{:?})));", top - 2. * step, top - step),
                        );
                    assert_eq!(cut(&body, top, false).triangle_count(), 0, "{faces}");
                }
            }
        }
    }
    assert_eq!(orders, 24);
}

#[test]
fn covered_open_top_apex_and_ridge_leave_no_flat_triangles() {
    let open = blocks(&[Block(0., 0., 1., 1., &[0., 3.])], false).replace("(1,4,3),(1,3,2),", "");
    assert_eq!(cut(&open, 3., false).triangle_count(), 0);
    let apex = format!(
        "#1=IFCTRIANGULATEDFACESET(#2,$,$,((1,3,2),(1,2,4),(2,3,4),(3,1,4)),$);\n\
         #2=IFCCARTESIANPOINTLIST3D(((0.,0.,511.),(1.,0.,511.),(0.,1.,511.),(0.,0.,{:?})));",
        512. - STEP_BELOW
    );
    assert_eq!(cut(&apex, 512., false).triangle_count(), 0);
    let ridge = extruded(&[[0., 0.], [2., 0.], [2., 2.], [1., 3.], [0., 2.]], 1.);
    assert_eq!(cut(&ridge, 3., false).triangle_count(), 0);
}

// #15161. The clip band admits both tips. Only the half-step rule
// distinguishes the retained volume from the covered apex above.
#[test]
fn a_one_step_tip_inside_the_clip_band_has_volume() {
    for inverted in [false, true] {
        let turn = if inverted { -1. } else { 1. };
        let base = turn * (512. - 4. * STEP_ABOVE);
        let tip = turn * (512. + STEP_ABOVE);
        let side = 5. * turn;
        let body = format!(
            "#1=IFCTRIANGULATEDFACESET(#2,$,$,((1,3,2),(1,2,4),(2,3,4),(3,1,4)),$);\n\
             #2=IFCCARTESIANPOINTLIST3D(((0.,0.,{base:?}),(5.,0.,{base:?}),(0.,{side:?},{base:?}),(0.,0.,{tip:?})));"
        );
        let z = turn * 512.;
        let mesh = cut(&body, z, inverted);
        // Similar triangles give unit legs on the cutting plane.
        assert_solid(&mesh, z, inverted, STEP_ABOVE, STEP_ABOVE / 6., "tip");
    }
}

#[test]
fn a_one_step_ridge_inside_the_clip_band_has_volume() {
    let eaves = 512. - 5. * STEP_BELOW;
    for inverted in [false, true] {
        let turn = if inverted { -1. } else { 1. };
        let ridge = turn * (512. + STEP_ABOVE);
        let body = blocks(&[Block(0., 0., 7., 1., &[511., eaves])], inverted)
            .replace(
                "(5,6,7),(5,7,8)",
                "(5,6,9),(8,10,7),(5,9,10),(5,10,8),(9,6,7),(9,7,10)",
            )
            .replace(
                "));",
                &format!(",(3.5,0.,{ridge:?}),(3.5,{turn:?},{ridge:?})));"),
            );
        let z = turn * 512.;
        // Two sevenths of a seven-metre roof span remain at the cut.
        assert_solid(
            &cut(&body, z, inverted),
            z,
            inverted,
            STEP_ABOVE,
            STEP_ABOVE,
            "ridge",
        );
    }
}

// #15161. Extrude the stepped x-z profile one unit in y. Omit the
// bottom or top in the caller. The optional fin shares the 2-3 tower edge.
fn stepped_host(inverted: bool, ledge: f64, fin: Option<bool>) -> String {
    let turn = if inverted { -1. } else { 1. };
    let mut points = Vec::new();
    for y in [0., 1.] {
        for (x, z) in [
            (0., 0.),
            (4., 0.),
            (4., 3.),
            (2., 3.),
            (2., ledge),
            (0., ledge),
        ] {
            points.push(format!("({x:?},{:?},{:?})", turn * y, turn * z));
        }
    }
    let mut faces = vec![
        "(1,2,5),(2,3,5),(3,4,5),(1,5,6)".to_owned(),
        "(7,11,8),(8,11,9),(9,11,10),(7,12,11)".to_owned(),
    ];
    for a in 1..=6 {
        let b = a % 6 + 1;
        let (c, d) = (a + 6, b + 6);
        faces.push(format!("({a},{c},{d}),({a},{d},{b})"));
    }
    if let Some(reverse) = fin {
        points.push(format!("(5.,0.,{:?})", 3. * turn));
        faces.push(if reverse { "(3,2,13)" } else { "(2,3,13)" }.to_owned());
    }
    format!(
        "#1=IFCTRIANGULATEDFACESET(#2,$,$,({}),$);\n#2=IFCCARTESIANPOINTLIST3D(({}));",
        faces.join(","),
        points.join(",")
    )
}

#[test]
fn open_bottom_does_not_keep_the_lower_ledge() {
    for inverted in [false, true] {
        let plane = if inverted { -2. } else { 2. };
        for z in [2., f64::from(2.0_f32.next_down())] {
            let body = stepped_host(inverted, z, None).replace("(1,7,8),(1,8,2),", "");
            let mesh = cut(&body, plane, inverted);
            assert_solid(&mesh, plane, inverted, 1., 2., "open step");
            assert!(mesh.positions.chunks_exact(3).all(|p| p[0] >= 2.));
        }
    }
}

#[test]
fn closed_step_aligns_a_rim_one_step_below_the_cut() {
    for inverted in [false, true] {
        let plane = if inverted { -2. } else { 2. };
        let body = stepped_host(inverted, f64::from(2.0_f32.next_down()), None);
        let mesh = cut(&body, plane, inverted);
        assert_solid(&mesh, plane, inverted, 1., 2., "closed step");
        assert!(mesh.positions.chunks_exact(3).all(|p| p[0] >= 2.));
    }
}

// The upper opening remains open. The cut itself closes, even beside
// a fin sharing one of the edges of the open tower.
#[test]
fn an_open_top_and_crossing_fin_do_not_restore_the_ledge() {
    for inverted in [false, true] {
        let plane = if inverted { -2. } else { 2. };
        for fin in [None, Some(false), Some(true)] {
            let open = stepped_host(inverted, 2., fin).replace("(3,9,10),(3,10,4),", "");
            let through = open.replace("(1,7,8),(1,8,2),", "");
            for body in [&open, &through] {
                let mesh = cut(body, plane, inverted);
                let points = mesh.positions.as_chunks::<3>().0;
                assert!(points.iter().all(|p| p[0] >= 2.));
                let mut area = 0.;
                let mut fins = 0;
                for &face in mesh.indices.as_chunks::<3>().0 {
                    let vertices = face.map(|i| points[i as usize].map(f64::from));
                    assert!(!vertices.iter().all(|p| p[2].abs() == 3.));
                    if vertices.iter().any(|p| p[0] > 4.) {
                        fins += 1;
                    } else if vertices.iter().all(|p| p[2] == plane) {
                        let [a, b, c] = vertices;
                        area += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
                            .abs()
                            / 2.;
                    }
                }
                assert_eq!(fins, if fin.is_some() { 2 } else { 0 });
                assert!((area - 2.).abs() < f64::from(f32::EPSILON));
            }
        }
    }
}

#[test]
fn open_bottom_keeps_a_closed_one_step_remnant() {
    let body = blocks(&[Block(0., 0., 1., 1., &[511., 512. + STEP_ABOVE])], false)
        .replace("(1,4,3),(1,3,2),", "");
    assert_solid(
        &cut(&body, 512., false),
        512.,
        false,
        STEP_ABOVE,
        STEP_ABOVE,
        "thin remnant",
    );
}

#[test]
fn disjoint_sections_use_local_weld_scales() {
    let width = 1. / 128.;
    let body = blocks(
        &[
            Block(0., 0., width, width, &[0., 2.]),
            Block(4096., 0., 4097., 1., &[0., 2.]),
            Block(3., 0., 4., 1., &[0., 1.]),
        ],
        false,
    );
    check_separate_caps(&body, width, 1.);

    // Its bounding box contains the small square, but the nearest
    // edge lies on x + y = 2048. Both rings are counter-clockwise.
    let mut diamond = body;
    for z in [0., 2.] {
        for (x, y, u, v) in [
            (4096., 0., 2048., 0.),
            (4097., 0., 4096., 2048.),
            (4097., 1., 2048., 4096.),
            (4096., 1., 0., 2048.),
        ] {
            let corner = format!("({x:?},{y:?},{z:?})");
            assert!(diamond.contains(&corner));
            diamond = diamond.replace(&corner, &format!("({u:?},{v:?},{z:?})"));
        }
    }
    check_separate_caps(&diamond, width, 4096. * 2048.);
}

fn check_separate_caps(body: &str, width: f64, large: f64) {
    let mesh = cut(body, 1., false);
    assert_solid(&mesh, 1., false, 1., large + width * width, "distant caps");
    let small: Vec<_> = mesh
        .indices
        .chunks_exact(3)
        .filter(|face| face.iter().all(|&i| mesh.positions[i as usize * 3] < 1.))
        .flatten()
        .copied()
        .collect();
    assert_eq!(signed_volume(&mesh.positions, &small), width * width);
    assert_eq!(open_edges(&mesh.positions, &small, Key::Bits), 0);
}

#[test]
fn crossing_fin_does_not_steal_the_tower_cap() {
    for reverse in [false, true] {
        let source = stepped_host(false, 2., Some(reverse));
        let open = source.replace("(1,7,8),(1,8,2),", "");
        for body in [&source, &open] {
            let mut mesh = cut(body, 2., false);
            let before = mesh.triangle_count();
            mesh.indices = mesh
                .indices
                .chunks_exact(3)
                .filter(|face| face.iter().all(|&i| mesh.positions[i as usize * 3] <= 4.))
                .flatten()
                .copied()
                .collect();
            assert_eq!(before - mesh.triangle_count(), 2);
            assert_solid(&mesh, 2., false, 1., 2., "tower beside a fin");
        }
    }
}

#[test]
fn two_sheets_can_hide_every_singleton_on_the_subdivided_seam() {
    for reversed in [false, true] {
        let body = sheet_and_boxes([512.; 4], reversed, [513., 514.], Some(1.))
            .replace("(17,19,20)", "(17,19,21),(21,19,20),(17,21,22),(21,20,22)")
            .replace("));", ",(1.,0.5,512.),(1.,0.5,513.)));");
        let mesh = cut(&body, 512., false);
        assert_eq!(mesh.triangle_count(), 16);
        assert!(mesh.positions.chunks_exact(3).all(|p| p[2] >= 512.));
    }
}

#[test]
fn nested_spans_cannot_exhaust_an_unrelated_box_budget() {
    let boxes = blocks(
        &[
            Block(0., 4., 1., 5., &[512. - STEP_BELOW, 512.]),
            Block(2., 4., 3., 5., &[513., 514.]),
        ],
        false,
    );
    // 64 nested intervals with 128 distinct ends give 4096 base
    // spans, exceeding even 16 times the combined edge count.
    // Repeat with hub 17 coincident with the thin box's first corner.
    // None of the fan edges overlaps a box edge.
    let corner = 512. - STEP_BELOW;
    for (hub_y, hub_z, base) in [(1., 511., 511.), (4., corner, 511.), (4., corner, corner)] {
        let mut points = format!(",(0.,{hub_y:?},{hub_z:?})");
        let mut faces = String::new();
        for i in 0..64 {
            use std::fmt::Write;
            write!(points, ",({i}.,0.,{base:?}),({}.,0.,{base:?})", 128 - i).unwrap();
            write!(faces, ",(17,{},{})", 18 + 2 * i, 19 + 2 * i).unwrap();
        }
        let body = boxes
            .replace("),$);", &format!("{faces}),$);"))
            .replace("));", &format!("{points}));"));
        let mesh = cut(&body, 512., false);
        if base == corner {
            // A flat fan forces the seam-budget fallback even after
            // separation. Keep the 64 sheet faces and the high box.
            assert_eq!(mesh.triangle_count(), 64 + 12);
            assert!(mesh
                .positions
                .chunks_exact(3)
                .all(|p| p[1] <= 4. || p[2] >= 513.));
        } else {
            assert_eq!(mesh.triangle_count(), 12);
            assert!(mesh.positions.chunks_exact(3).all(|p| p[2] >= 513.));
        }
    }
}

#[test]
fn a_distant_box_does_not_save_a_covered_apex() {
    let body = blocks(&[Block(3., 0., 4., 1., &[513., 514.])], false)
        .replace("),$);", ",(9,11,10),(9,10,12),(10,11,12),(11,9,12)),$);")
        .replace(
            "));",
            &format!(
                ",(0.,0.,511.),(1.,0.,511.),(0.,1.,511.),(0.,0.,{:?})));",
                512. - STEP_BELOW
            ),
        );
    let mesh = cut(&body, 512., false);
    assert_eq!(mesh.triangle_count(), 12);
    assert!(mesh.positions.chunks_exact(3).all(|p| p[2] >= 513.));
}

// #15161. Compare horizontal footprints, including on sloping cuts.
// A lid over the hole adds area even when its winding is reversed.
fn cap_area(mesh: &Mesh, z: f64, slope: f64, cavity: bool) -> f64 {
    let points = mesh.positions.as_chunks::<3>().0;
    let mut measured = 0.;
    for &face in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = face.map(|i| points[i as usize].map(f64::from));
        if ![a, b, c]
            .iter()
            .all(|p| (p[2] + p[0] * slope - z).abs() <= 4. * f64::from(f32::EPSILON))
        {
            continue;
        }
        let twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        measured += twice.abs() / 2.;
        if cavity && twice != 0. {
            let x = (a[0] + b[0] + c[0]) / 3.;
            let y = (a[1] + b[1] + c[1]).abs() / 3.;
            assert!(!(x > 1. && x < 3. && y > 1. && y < 3.), "lid in cavity");
        }
    }
    measured
}

fn check_cap(mesh: &Mesh, z: f64, slope: f64, area: f64, cavity: bool) {
    let measured = cap_area(mesh, z, slope, cavity);
    // The front of the four-metre wall can be displaced by ten microns.
    assert!(
        (measured - area).abs() < 0.00005,
        "measured {measured}, expected {area}"
    );
}

#[test]
fn a_loose_cut_on_the_open_top_keeps_the_inner_ring() {
    for inverted in [false, true] {
        let turn = if inverted { -1. } else { 1. };
        for fin in ["(6,7,25)", "(7,6,25)"] {
            let body = shells(
                &[
                    Block(0., 0., 4., 4., &[0., 3.]),
                    Block(1., 1., 3., 3., &[1., 2.5]),
                    Block(6., 0., 7., 1., &[0., 2.]),
                ],
                inverted,
                Some(1),
            )
            .replace("(5,6,7),(5,7,8)", fin)
            .replace("));", &format!(",(6.,{:?},{turn:?})));", turn * 2.));
            let mesh = cut(&body, 2. * turn, inverted);
            check_cap(&mesh, 2. * turn, 0., 12., true);
            assert!(mesh
                .positions
                .chunks_exact(3)
                .any(|p| p[0] == 5. && p[2].abs() == 2.));
        }
    }
}

#[test]
fn a_loose_cut_on_the_open_tower_does_not_restore_its_ledge() {
    for inverted in [false, true] {
        let turn = if inverted { -1. } else { 1. };
        for fin in ["(3,9,13)", "(9,3,13)"] {
            let body = stepped_host(inverted, 2., None)
                .replace("(3,9,10),(3,10,4)", fin)
                .replace("));", &format!(",(5.,{:?},{turn:?})));", turn * 0.5));
            let mesh = cut(&body, 2. * turn, inverted);
            check_cap(&mesh, 2. * turn, 0., 2., false);
            assert!(mesh.positions.chunks_exact(3).all(|p| p[0] >= 2.));
            let points = mesh.positions.as_chunks::<3>().0;
            let fins = mesh
                .indices
                .chunks_exact(3)
                .filter(|t| t.iter().any(|&i| points[i as usize][0] > 4.))
                .count();
            assert_eq!(fins, 2);
        }
    }
}

#[test]
fn a_hairline_seam_does_not_split_the_cut_through_a_wall_corner() {
    for gap in ["0.000001", "0.00001"] {
        for contact in [false, true] {
            let mut body = blocks(&[Block(0., 0., 4., 0.3, &[0., 3.])], false)
                .replace("(1,2,6),(1,6,5)", "(9,10,11),(9,11,12)")
                .replace(
                    "));",
                    &format!(",(0.,{gap},0.),(4.,{gap},0.),(4.,{gap},3.),(0.,{gap},3.)));"),
                );
            if contact {
                // A separate tetrahedron lies behind the plane with one face on it.
                body = body
                    .replace("),$);", ",(13,14,15),(13,16,14),(14,16,15),(15,16,13)),$);")
                    .replace("));", ",(8.,0.,1.),(9.,0.,0.75),(8.,1.,1.),(8.,0.,0.)));");
            }
            let mesh = sloping_cut(&body, 4);
            check_cap(&mesh, 3., 0.25, 1.2, false);
            // The original seam continues above the cut. Check both
            // edge directions on the shared 0.1 mm closure grid.
            assert!(ifc_lite_geometry::mesh_check::is_watertight(&mesh));
        }
    }
}

#[test]
fn a_sloping_cut_through_a_fin_and_a_cavity_has_one_annular_cap() {
    let body = shells(
        &[
            Block(0., 0., 4., 4., &[0., 3.]),
            Block(1., 1., 3., 3., &[1., 2.5]),
        ],
        false,
        Some(1),
    );
    for fin in ["(2,17,18),(2,18,6)", "(2,18,17),(2,6,18)"] {
        let with_fin = body
            .replace("),$);", &format!(",{fin}),$);"))
            .replace("));", ",(6.,0.,0.),(6.,0.,3.)));");
        let mesh = sloping_cut(&with_fin, 2);
        check_cap(&mesh, 3., 0.5, 12., true);
        assert!(mesh.positions.chunks_exact(3).any(|p| p[0] == 6.));
    }
}

// #15161. The open top continues into a ramp and a real horizontal sheet.
// Filling a different ring (the box) does not close the sheet's free rim.
#[test]
fn a_partial_fill_does_not_consume_a_sheet_on_a_loose_chain() {
    let body = blocks(&[Block(0., 0., 4., 4., &[0., 3.])], false)
        .replace("(5,6,7),(5,7,8)", "(7,6,9),(9,6,10),(10,11,12),(10,12,9)")
        .replace("));", ",(5.,3.,2.),(5.,1.,2.),(6.,1.,2.),(6.,3.,2.)));");
    let mesh = cut(&body, 2., false);
    check_cap(&mesh, 2., 0., 18., false);
    assert!(mesh
        .positions
        .chunks_exact(3)
        .any(|p| p[0] == 6. && p[2] == 2.));
}

// #15161. The intermediate course touches the plane without putting a
// whole triangle on it. A single 41 mm weld pinches the small base to a point.
#[test]
fn a_distant_wall_course_does_not_turn_a_prism_into_a_pyramid() {
    let w = 1. / 128.;
    for levels in [&[0., 1., 2.][..], &[0., 2.][..]] {
        let body = blocks(
            &[
                Block(0., 0., w, w, &[0., 2.]),
                Block(4096., 0., 4097., 1., levels),
            ],
            false,
        );
        check_separate_caps(&body, w, 1.);
    }
}

// #15161. A separate front panel leaves two cut chains. The other
// three walls and the shaft are one component through the end slabs.
#[derive(Default)]
struct PanelHost {
    points: Vec<[f64; 3]>,
    faces: Vec<[usize; 3]>,
}

impl PanelHost {
    fn quad(&mut self, a: usize, b: usize, c: usize, d: usize) {
        self.faces.extend([[a, b, c], [a, c, d]]);
    }

    fn corners(&mut self, x: f64, y: f64, right: f64, back: f64) -> usize {
        let base = self.points.len();
        for z in [0., 3.] {
            for [u, v] in [[x, y], [right, y], [right, back], [x, back]] {
                self.points.push([u, v, z]);
            }
        }
        base
    }

    fn wall(&mut self, x: f64, gap: f64, shaft: bool) {
        self.wall_seams(x, gap, shaft, 0.);
    }

    fn wall_seams(&mut self, x: f64, gap: f64, shaft: bool, shaft_gap: f64) {
        let b = self.corners(x, 0., x + 4., 1.);
        for i in 1..4 {
            let a = b + i;
            let next = b + (i + 1) % 4;
            self.quad(a, next, next + 4, a + 4);
        }
        if shaft {
            let s = self.corners(x + 1., 0.3, x + 2., 0.7);
            for i in 0..4 {
                let j = (i + 1) % 4;
                if i == 0 && shaft_gap > 0. {
                    let f = self.points.len();
                    for z in [0., 3.] {
                        self.points
                            .extend([[x + 1., 0.3 + shaft_gap, z], [x + 2., 0.3 + shaft_gap, z]]);
                    }
                    self.quad(f, f + 2, f + 3, f + 1);
                } else {
                    self.quad(s + i, s + i + 4, s + j + 4, s + j);
                }
                self.quad(b + i, s + i, s + j, b + j);
                self.quad(b + i + 4, b + j + 4, s + j + 4, s + i + 4);
            }
        } else {
            self.quad(b, b + 3, b + 2, b + 1);
            self.quad(b + 4, b + 5, b + 6, b + 7);
        }
        let f = self.points.len();
        for z in [0., 3.] {
            self.points.extend([[x, gap, z], [x + 4., gap, z]]);
        }
        self.quad(f, f + 1, f + 3, f + 2);
    }

    fn contact_box(&mut self, slope: f64, level: f64) {
        let b = self.corners(6., 0., 7., 1.);
        for p in &mut self.points[b + 4..] {
            p[2] = level - slope * p[0];
        }
        for i in 0..4 {
            let a = b + i;
            let next = b + (i + 1) % 4;
            self.quad(a, next, next + 4, a + 4);
        }
        self.quad(b, b + 3, b + 2, b + 1);
        self.quad(b + 4, b + 5, b + 6, b + 7);
    }

    fn body(&self) -> String {
        let points = self
            .points
            .iter()
            .map(|[x, y, z]| format!("({x:.8},{y:.8},{z:.8})"))
            .collect::<Vec<_>>();
        let faces = self
            .faces
            .iter()
            .map(|&[a, b, c]| format!("({},{},{})", a + 1, b + 1, c + 1))
            .collect::<Vec<_>>();
        format!(
            "#1=IFCTRIANGULATEDFACESET(#2,$,$,({}),$);\n#2=IFCCARTESIANPOINTLIST3D(({}));",
            faces.join(","),
            points.join(",")
        )
    }
}

fn check_panel(mesh: &Mesh, left: f64, level: f64, slope: f64, shaft: bool) {
    check_panel_area(mesh, left, level, slope, shaft, 0.00005);
}

fn check_panel_area(mesh: &Mesh, left: f64, level: f64, slope: f64, shaft: bool, tolerance: f64) {
    check_wall_section(
        mesh,
        left,
        level,
        slope,
        shaft.then_some((1.5, 0.4)),
        tolerance,
    );
}

fn check_wall_section(
    mesh: &Mesh,
    left: f64,
    level: f64,
    slope: f64,
    opening: Option<(f64, f64)>,
    tolerance: f64,
) {
    let points = mesh.positions.as_chunks::<3>().0;
    let mut area = 0.;
    for &face in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = face.map(|i| points[i as usize].map(f64::from));
        if ![a, b, c].iter().all(|p| {
            (left..=left + 4.).contains(&p[0])
                && (p[2] + slope * p[0] - level).abs() <= 4. * f64::from(f32::EPSILON)
        }) {
            continue;
        }
        let cross = |a: [f64; 3], b: [f64; 3], x: f64, y: f64| {
            (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
        };
        let twice = cross(a, b, c[0], c[1]);
        if twice == 0. {
            continue;
        }
        area += twice.abs() / 2.;
        if let Some((centre, _)) = opening {
            // The centre must not be covered, including on a lid diagonal.
            assert!(
                [(a, b), (b, c), (c, a)]
                    .iter()
                    .any(|&(p, q)| cross(p, q, left + centre, 0.5) * twice < 0.),
                "cap across shaft"
            );
        }
    }
    let expected = 4. - opening.map_or(0., |(_, area)| area);
    assert!(
        (area - expected).abs() < tolerance,
        "panel at {left}: {area}"
    );
}

#[test]
fn a_closed_shaft_ring_does_not_hide_the_open_wall_seam() {
    let horizontal = "#91=IFCAXIS2PLACEMENT3D(#90,$,$);";
    let sloped = concat!(
        "#87=IFCDIRECTION((1.,0.,4.));\n",
        "#88=IFCDIRECTION((0.,1.,0.));\n",
        "#91=IFCAXIS2PLACEMENT3D(#90,#87,#88);"
    );
    for gap in [0.000001, 0.00001] {
        for (level, slope, axis) in [(1.5, 0., horizontal), (3., 0.25, sloped)] {
            let mut host = PanelHost::default();
            host.wall(0., gap, true);
            host.contact_box(slope, level);
            for agreement in ["T", "F"] {
                let mesh = cut_along(&host.body(), level, agreement, axis);
                check_panel(&mesh, 0., level, slope, true);
            }
        }
    }
}

#[test]
fn loose_sheets_and_attached_fins_do_not_veto_a_panel_seam() {
    for gap in [0.000001, 0.00001] {
        // The sheet ending near x=0 enters the probe but contributes
        // no ring edge. The back fin shares the wall edge exactly.
        for (x, y) in [(8., 0.), (4000., 0.), (-1., 0.000004), (4., 1.)] {
            for reverse in [false, true] {
                let mut host = PanelHost::default();
                host.wall(0., gap, false);
                host.contact_box(0., 1.5);
                let f = host.points.len();
                for z in [0., 3.] {
                    host.points.extend([[x, y, z], [x + 1., y, z]]);
                }
                if reverse {
                    host.quad(f, f + 2, f + 3, f + 1);
                } else {
                    host.quad(f, f + 1, f + 3, f + 2);
                }
                let mesh = cut(&host.body(), 1.5, false);
                check_panel(&mesh, 0., 1.5, 0., false);
                assert!(mesh
                    .positions
                    .chunks_exact(3)
                    .any(|p| p[0] == (x + 0.5) as f32 && p[1] == y as f32 && p[2] == 1.5));
            }
        }
    }
}

#[test]
fn separated_panel_seams_each_close_on_their_own_grid() {
    let mut host = PanelHost::default();
    host.wall(0., 0.000001, false);
    host.wall(10., 0.00001, false);
    host.contact_box(0., 1.5);
    let mesh = cut(&host.body(), 1.5, false);
    for x in [0., 10.] {
        check_panel(&mesh, x, 1.5, 0., false);
    }
}

// #15161. One half of the front panel has a co-directed copy.
// Keep the real panel in the ring even with the loose face first.
#[test]
fn a_coincident_triangle_does_not_steal_the_wall_or_lid_its_shaft() {
    for gap in [0.000001, 0.00001] {
        for first in [false, true] {
            let mut host = PanelHost::default();
            host.wall(0., gap, true);
            let f = host.points.len();
            host.points
                .extend([[0., 0.000004, 0.], [4., 0.000004, 3.], [0., 0.000004, 3.]]);
            host.faces.push([f, f + 1, f + 2]);
            if first {
                host.faces.rotate_right(1);
            }
            let mesh = cut(&host.body(), 1.5, false);
            check_panel(&mesh, 0., 1.5, 0., true);
            assert!(mesh
                .positions
                .chunks_exact(3)
                .any(|p| p == [0., 0.000004, 3.]));
        }
    }
}

// Even an irreparable outer wall must not acquire a lid on its inner ring.
#[test]
fn a_missing_front_panel_does_not_turn_a_shaft_into_a_solid() {
    let mut host = PanelHost::default();
    host.wall(0., 0.00001, true);
    host.faces.truncate(host.faces.len() - 2);
    for upside_down in [false, true] {
        let mesh = cut(&host.body(), 1.5, upside_down);
        assert!(!mesh.is_empty());
        check_cap(&mesh, 1.5, 0., 0., false);
    }
}

// #15161. The projected front diagonal moves by the gap while the
// endpoints snap back. Its triangular area loss is 4 * gap / 2.
#[test]
fn distant_panel_walls_can_close_only_on_the_host_grid() {
    for gap in [0.00003, 0.00005, 0.0001] {
        for shaft in [false, true] {
            let mut host = PanelHost::default();
            for x in [0., 40.] {
                host.wall(x, gap, shaft);
            }
            let mesh = cut(&host.body(), 1.5, false);
            for x in [0., 40.] {
                check_panel_area(&mesh, x, 1.5, 0., shaft, 2. * gap + 0.000001);
            }
        }
    }
}

impl PanelHost {
    fn closed_box(&mut self, x: f64, width: f64) {
        let b = self.corners(x, 0., x + width, width);
        for i in 0..4 {
            let j = (i + 1) % 4;
            self.quad(b + i, b + j, b + j + 4, b + i + 4);
        }
        self.quad(b, b + 3, b + 2, b + 1);
        self.quad(b + 4, b + 5, b + 6, b + 7);
    }
}

#[test]
fn a_wide_seam_retry_keeps_finished_sections_off_the_host_grid() {
    let w = 1. / 128.;
    for tiny in [false, true] {
        let mut host = PanelHost::default();
        if tiny {
            host.closed_box(0., w);
            // One metre above the cut, as in the distant-prism control.
            for p in &mut host.points {
                p[2] = 0.5 + p[2] * (2. / 3.);
            }
            host.wall(40., 0.00005, true);
            host.closed_box(4096., 1.);
        } else {
            host.wall(0., 0.00005, false);
            host.closed_box(40., 1.);
        }
        let mesh = cut(&host.body(), 1.5, false);
        check_panel_area(&mesh, if tiny { 40. } else { 0. }, 1.5, 0., tiny, 0.000101);
        if tiny {
            let small: Vec<_> = mesh
                .indices
                .chunks_exact(3)
                .filter(|t| t.iter().all(|&i| mesh.positions[i as usize * 3] < 1.))
                .flatten()
                .copied()
                .collect();
            assert_eq!(signed_volume(&mesh.positions, &small), w * w);
            assert_eq!(open_edges(&mesh.positions, &small, Key::Bits), 0);
        } else {
            let mut cap = 0.;
            for &face in mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = face.map(|i| mesh.positions.as_chunks::<3>().0[i as usize]);
                if [a, b, c].iter().all(|p| p[0] >= 40. && p[2] == 1.5) {
                    cap +=
                        ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])).abs() / 2.;
                }
            }
            assert_eq!(cap, 1.);
        }
    }
}

// Each short panel has its own corner offsets. Near the lid its
// clipped diagonal is too small even to find the adjacent panel.
#[test]
fn a_round_tank_closes_near_its_lid_as_well_as_at_mid_height() {
    let mut host = PanelHost::default();
    let step = std::f64::consts::TAU / 64.;
    let corner = |i: i32, shift: f64, z: f64| {
        let angle = f64::from(i % 64) * step;
        [5. * angle.cos() + shift, 5. * angle.sin() + shift, z]
    };
    host.points.push([0., 0., 3.]);
    for i in 0..64 {
        let shift = if i % 2 == 0 { 0.000015 } else { -0.000015 };
        let f = host.points.len();
        for z in [0., 3.] {
            host.points
                .extend([corner(i, shift, z), corner(i + 1, shift, z)]);
        }
        host.quad(f, f + 1, f + 3, f + 2);
        host.points
            .extend([corner(i, 0., 3.), corner(i + 1, 0., 3.)]);
        host.faces.push([0, f + 4, f + 5]);
    }
    for z in [1.5, 2.95] {
        let mesh = cut(&host.body(), z, false);
        check_cap(&mesh, z, 0., 32. * 25. * step.sin(), false);
    }
}

// #15161. A locally closed outer ring must still admit the shaft panel,
// and a locally closed shaft must not keep the outer wall open.
#[test]
fn wall_and_shaft_can_close_at_different_weld_scales() {
    for (outer, inner) in [(0.000005, 0.00005), (0.00005, 0.000005), (0.000001, 0.0001)] {
        let mut host = PanelHost::default();
        host.wall_seams(0., outer, true, inner);
        host.closed_box(40., 1.);
        for reverse in [false, true] {
            let mesh = cut(&host.body(), 1.5, reverse);
            check_panel_area(&mesh, 0., 1.5, 0., true, 0.0002);
            let area = cap_area(&mesh, 1.5, 0., false);
            assert!(
                (area - 4.6).abs() < 0.0002,
                "outer {outer}, inner {inner}: {area}"
            );
        }
    }
}

// The two towers share one shell below the cut. Only the narrow
// front closes locally. The second pass must keep that finished rim.
#[test]
fn a_second_tower_on_the_same_slab_can_need_a_wider_weld() {
    let mut host = PanelHost::default();
    for (x, right) in [(0., 1.), (1., 9.), (9., 10.)] {
        let b = host.corners(x, 0., right, 1.);
        for p in &mut host.points[b + 4..] {
            p[2] = 1.;
        }
        host.quad(b, b + 3, b + 2, b + 1);
        host.quad(b, b + 1, b + 5, b + 4);
        host.quad(b + 2, b + 3, b + 7, b + 6);
        if x == 1. {
            host.quad(b + 4, b + 5, b + 6, b + 7);
            continue;
        }
        if x == 0. {
            host.quad(b + 3, b, b + 4, b + 7);
        } else {
            host.quad(b + 1, b + 2, b + 6, b + 5);
        }
        let t = host.corners(x, 0., right, 1.);
        for p in &mut host.points[t..t + 4] {
            p[2] = 1.;
        }
        for i in 1..4 {
            let j = (i + 1) % 4;
            host.quad(t + i, t + j, t + j + 4, t + i + 4);
        }
        host.quad(t + 4, t + 5, t + 6, t + 7);
        let gap = if x == 0. { 0.000005 } else { 0.0002 };
        let f = host.points.len();
        for z in [1., 3.] {
            host.points.extend([[x, gap, z], [right, gap, z]]);
        }
        host.quad(f, f + 1, f + 3, f + 2);
    }
    host.closed_box(60., 1.);
    let mesh = cut(&host.body(), 1.5, false);
    let area = cap_area(&mesh, 1.5, 0., false);
    assert!((area - 3.).abs() < 0.0002, "two towers and a box: {area}");
}

// #15161. Each duct panel contributes two cut segments. At z=2.75
// one can vanish on the host grid without opening the duct rim.
#[test]
fn short_duct_segments_do_not_block_the_wider_wall_seam() {
    check_duct_wall(2., 0.05, 100., &[2.75, 1.5]);
}

// #15161. At 7 mm a single local rim weld splits across host cells.
// The extra vertex must neither prevent the wall cap nor seal the duct.
#[test]
fn a_split_duct_corner_near_the_base_keeps_the_wall_cap() {
    check_duct_wall(1.5, 0.2, 12., &[0.007]);
}

fn check_duct_wall(centre: f64, radius: f64, box_x: f64, levels: &[f64]) {
    let mut host = PanelHost::default();
    let b = host.corners(0., 0., 4., 1.);
    for i in 1..4 {
        let j = (i + 1) % 4;
        host.quad(b + i, b + j, b + j + 4, b + i + 4);
    }
    let rim = host.points.len();
    let step = std::f64::consts::TAU / 64.;
    for z in [0., 3.] {
        for i in 0..64 {
            let a = f64::from(i) * step;
            host.points
                .push([centre + radius * a.cos(), 0.5 + radius * a.sin(), z]);
        }
    }
    // Fan each quadrant to the corresponding wall corner. Bridge the
    // fans along each outer edge so the duct and wall are one shell.
    for i in 0..64 {
        let a = rim + i;
        let c = rim + (i + 1) % 64;
        let k = (i / 16 + 2) % 4;
        host.quad(a, a + 64, c + 64, c);
        host.faces.push([b + k, a, c]);
        host.faces.push([b + k + 4, c + 64, a + 64]);
        if i % 16 == 15 {
            let j = (k + 1) % 4;
            host.faces.push([b + k, c, b + j]);
            host.faces.push([b + k + 4, b + j + 4, c + 64]);
        }
    }
    let front = host.points.len();
    for z in [0., 3.] {
        host.points.extend([[0., 0.00005, z], [4., 0.00005, z]]);
    }
    host.quad(front, front + 1, front + 3, front + 2);
    host.closed_box(box_x, 1.);
    let duct_area = 32. * radius * radius * step.sin();
    for &z in levels {
        for reverse in [false, true] {
            let mesh = cut(&host.body(), z, reverse);
            check_wall_section(&mesh, 0., z, 0., Some((centre, duct_area)), 0.0005);
            let area = cap_area(&mesh, z, 0., false);
            assert!(
                (area - (5. - duct_area)).abs() < 0.0005,
                "z={z}, reverse={reverse}: {area}"
            );
        }
    }
}

// #15161. Two millimetres below the top, a shaft corner may acquire
// a different representative even when no complete rim disappears.
#[test]
fn near_top_cuts_keep_shafts_open_while_closing_split_walls() {
    let mut pair = PanelHost::default();
    for x in [0., 40.] {
        pair.wall(x, 0.00005, true);
    }
    let mut mixed = PanelHost::default();
    mixed.wall_seams(0., 0.00005, true, 0.000005);
    mixed.closed_box(40., 1.);
    let z = 2.998;
    for reverse in [false, true] {
        let mesh = cut(&pair.body(), z, reverse);
        for x in [0., 40.] {
            check_panel_area(&mesh, x, z, 0., true, 0.0005);
        }
        let area = cap_area(&mesh, z, 0., false);
        assert!((area - 7.2).abs() < 0.001, "paired walls: {area}");
        let mesh = cut(&mixed.body(), z, reverse);
        check_panel_area(&mesh, 0., z, 0., true, 0.0005);
        let area = cap_area(&mesh, z, 0., false);
        assert!((area - 4.6).abs() < 0.0005, "mixed seams: {area}");
    }
}

// #15161. One panel with two slits and a complete square opening.
// Closing both slits on the host grid can still lose that opening.
#[test]
fn a_net_gain_in_rings_must_not_put_a_lid_over_a_small_shaft() {
    fn strip(host: &mut PanelHost, path: &[[f64; 2]]) -> Vec<usize> {
        let mut bottom = Vec::new();
        for &[x, y] in path {
            let b = host.points.len();
            host.points.extend([[x, y, 0.], [x, y, 3.]]);
            if let Some(&a) = bottom.last() {
                host.quad(a, b, b + 1, a + 1);
            }
            bottom.push(b);
        }
        bottom
    }

    let slit = 0.0002;
    for half in [0.0002, 0.01] {
        let mut host = PanelHost::default();
        let outer = strip(
            &mut host,
            &[
                [slit, -0.5],
                [2., -0.5],
                [2., 0.5],
                [-2., 0.5],
                [-2., -0.5],
                [0., -0.5],
            ],
        );
        let shaft = strip(
            &mut host,
            &[
                [1.5, 0.],
                [1.5, -0.2],
                [0.5, -0.2],
                [0.5, 0.2],
                [1.5, 0.2],
                [1.5, slit],
            ],
        );
        let hole = strip(
            &mut host,
            &[
                [-half, -half],
                [-half, half],
                [half, half],
                [half, -half],
                [-half, -half],
            ],
        );
        // Join the three strips by shared edges below the cut.
        host.quad(outer[3], outer[2], shaft[4], shaft[3]);
        host.quad(shaft[3], shaft[2], hole[3], hole[2]);
        host.closed_box(100., 1.);
        let mesh = cut(&host.body(), 1.5, false);
        let points = mesh.positions.as_chunks::<3>().0;
        for &corner in &hole[..4] {
            let [x, y, _] = host.points[corner];
            assert!(points.contains(&[x as f32, y as f32, 1.5]));
        }

        // The 0.4 mm hole is smaller than an area tolerance. Test its
        // centre directly, including a point on a cap triangle's edge.
        let mut box_area = 0.;
        for &face in mesh.indices.as_chunks::<3>().0 {
            let [a, b, c] = face.map(|i| points[i as usize].map(f64::from));
            if [a, b, c].iter().all(|p| p[2] == 1.5) {
                let sides = [(a, b), (b, c), (c, a)].map(|(p, q)| p[0] * q[1] - p[1] * q[0]);
                let twice = sides.iter().sum::<f64>();
                if [a, b, c].iter().all(|p| p[0] >= 100.) {
                    box_area += twice.abs() / 2.;
                }
                if twice != 0. {
                    assert!(
                        sides.iter().any(|&v| v < 0.) && sides.iter().any(|&v| v > 0.),
                        "cap covers the origin"
                    );
                }
            }
        }
        assert_eq!(box_area, 1., "lost the separate box");
        if half == 0.01 {
            // A larger rim survives, so both slits should still close.
            let area = cap_area(&mesh, 1.5, 0., false);
            assert!((area - 4.5996).abs() < 0.0001, "cap area {area}");
        }
    }
}
