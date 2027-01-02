// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A chase longer than its wall is high, next to a second opening.
//!
//! The wall is 5 x 0.2 x 3 m. The chase is 4 m long, 0.1 m deep and 0.1 m
//! high, extruded along the wall's height. The rectangle paths used to take it
//! for a window that falls short of the wall's faces and stretched it from
//! floor to ceiling: 1.550 m3 where 2.460 is right, in a closed mesh. The
//! chase alone took another path and was right. Real wall:
//! `advanced_model.ifc` #555433, `wall_opening_cut_regression.rs` in
//! `rust/geometry`.

use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use ifc_lite_testkit::step::step_file;

const WALL: u32 = 20;

/// How an opening is authored: a horizontal profile extruded up, or a profile
/// in the wall's face extruded through its thickness.
#[derive(Clone, Copy)]
enum Extruded {
    Up,
    Through,
}
use Extruded::{Through, Up};

/// A box `[x0, y0, z0, x1, y1, z1]` as an `IfcProductDefinitionShape`, `id + 7`.
/// With `arch`, the top edge of a `Through` box rises to a point by that much.
fn solid(lines: &mut Vec<String>, id: u32, b: [f64; 6], extruded: Extruded, arch: f64) {
    let [x0, y0, z0, x1, y1, z1] = b;
    // Profile corners, the start height, and the placement's axis pair.
    let (mut ring, origin, axes, depth) = match extruded {
        Up => (vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [0., 0., z0], "#3,#4", z1 - z0),
        // Profile x is world z, profile y is world x: z cross x is y.
        Through => (vec![[z0, x0], [z1, x0], [z1, x1], [z0, x1]], [0., y0, 0.], "#5,#3", y1 - y0),
    };
    if arch > 0.0 {
        ring.insert(2, [z1 + arch, (x0 + x1) * 0.5]);
    }
    let corners: Vec<String> = ring.iter().map(|[x, y]| format!("({x:?},{y:?})")).collect();
    lines.extend([
        format!("#{id}=IFCCARTESIANPOINTLIST2D(({}));", corners.join(",")),
        format!("#{}=IFCINDEXEDPOLYCURVE(#{id},$,.F.);", id + 1),
        format!("#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});", id + 2, id + 1),
        format!("#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));", id + 3, origin[0], origin[1], origin[2]),
        format!("#{}=IFCAXIS2PLACEMENT3D(#{},{axes});", id + 4, id + 3),
        format!("#{}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{depth:?});", id + 5, id + 2, id + 4),
        format!("#{}=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#{}));", id + 6, id + 5),
        format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", id + 7, id + 6),
    ]);
}

type Opening = ([f64; 6], Extruded, f64);

fn cut_volume(openings: &[Opening]) -> f64 {
    let mut lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#3=IFCDIRECTION((0.,0.,1.));",
        "#4=IFCDIRECTION((1.,0.,0.));",
        "#5=IFCDIRECTION((0.,1.,0.));",
        "#6=IFCAXIS2PLACEMENT3D(#1,#3,#4);",
        "#7=IFCLOCALPLACEMENT($,#6);",
        "#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#6,$);",
        "#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#10=IFCUNITASSIGNMENT((#9));",
        "#11=IFCPROJECT('0LongChase00000000001',$,'Project',$,$,$,$,(#8),#10);",
    ]
    .map(String::from)
    .to_vec();
    solid(&mut lines, 100, [0., 0., 0., 5., 0.2, 3.], Up, 0.0);
    lines.push(format!("#{WALL}=IFCWALL('0LongChase00000000002',$,'Wall',$,$,#7,#107,$,$);"));
    for (i, &(bounds, extruded, arch)) in openings.iter().enumerate() {
        let id = 200 + 100 * i as u32;
        solid(&mut lines, id, bounds, extruded, arch);
        lines.push(format!("#{}=IFCOPENINGELEMENT('0LongChase000000001{i:02}',$,$,$,$,#7,#{},$,$);", id + 8, id + 7));
        lines.push(format!("#{}=IFCRELVOIDSELEMENT('0LongChase000000002{i:02}',$,$,$,#{WALL},#{});", id + 9, id + 8));
    }
    let ifc = step_file("IFC4", &lines);
    let result = process(ifc.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let wall: Vec<_> = result.meshes.iter().filter(|mesh| mesh.express_id == WALL).collect();
    assert_eq!(wall.len(), 1, "the wall is one mesh");
    let (positions, indices) = (&wall[0].positions, &wall[0].indices);
    assert_eq!(open_edges(positions, indices, Key::Grid(1.0e-5)), 0, "the wall must be closed");
    signed_volume(positions, indices)
}

const CHASE: Opening = ([0.5, 0.0, 2.5, 4.5, 0.1, 2.6], Up, 0.0);

fn door(top: f64) -> Opening {
    ([1.0, -0.1, 0.0, 2.0, 0.3, top], Through, 0.0)
}

#[test]
fn a_long_chase_is_not_stretched_from_floor_to_ceiling() {
    // Uncut 3.0 m3, the chase 0.04, a door 1 m wide 0.2 per metre of height.
    let window: Opening = ([1.0, -0.1, 2.0, 2.0, 0.3, 2.8], Through, 0.0);
    let arched: Opening = ([1.0, -0.1, 0.0, 2.0, 0.3, 2.3], Through, 0.2);
    let sideways: Opening = (CHASE.0, Through, 0.0);
    for (what, openings, exact) in [
        ("door up to the chase", vec![CHASE, door(2.5)], 2.46),
        ("openings swapped", vec![door(2.5), CHASE], 2.46),
        // Shares 1 x 0.1 x 0.05 m with the chase.
        ("door into the chase", vec![CHASE, door(2.55)], 2.455),
        // Shares 1 x 0.1 x 0.1 m with the chase.
        ("window across the chase", vec![CHASE, window], 2.81),
        // The arch adds 1 x 0.2 / 2 m2 and ends at the chase.
        ("arched door", vec![CHASE, arched], 2.48),
        ("chase alone", vec![CHASE], 2.96),
        ("door clear of the chase", vec![CHASE, door(2.1)], 2.54),
        ("chase extruded through the wall", vec![sideways, door(2.5)], 2.46),
    ] {
        let volume = cut_volume(&openings);
        // The kernel grid is 15 um, over 33 m2 of wall surface.
        assert!((volume - exact).abs() < 2.0e-4, "{what}: {volume:.6} m3, exact {exact}");
    }
}

#[test]
fn a_window_goes_through_only_if_under_a_millimetre_short() {
    // What the extension is for: 1 x 1 m, half a millimetre short of each face.
    // Until #16102 5 mm went through as well. Now that is a cavity, as drawn.
    for (what, short, exact) in [("0.5 mm short", 0.0005, 3.0 - 0.2), ("5 mm short", 0.005, 3.0 - 0.19)] {
        let window: Opening = ([3.0, short, 1.0, 4.0, 0.2 - short, 2.0], Through, 0.0);
        let volume = cut_volume(&[window]);
        assert!((volume - exact).abs() < 2.0e-4, "{what}: {volume:.6} m3, exact {exact}");
    }
}
