// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14799: which empty operands are empty as authored. Every loss below is one
//! the kernel does not report as a failure, so only the doubt it leaves tells.

use super::*;
use crate::diagnostics::BoolFailureReason;
use crate::router::GeometryProcessor;
use crate::{GeometryRouter, Mesh};
use ifc_lite_core::{EntityDecoder, IfcSchema};

/// `#1` is the unit cube, `#2` the cube beside it, from x = 1 to 2.
const TWO_BLOCKS: &str = "#1=IFCBLOCK($,1.,1.,1.);\n#2=IFCBLOCK(#3,1.,1.,1.);\n\
#3=IFCAXIS2PLACEMENT3D(#4,$,$);\n#4=IFCCARTESIANPOINT((1.,0.,0.));\n";

/// Block `#id` with its low corner at `x` on the x axis, `width` wide, 1 x 1 across.
fn block(id: u32, x: f64, width: f64) -> String {
    format!("#{id}=IFCBLOCK(#{},{width:?},1.,1.);\n#{}=IFCAXIS2PLACEMENT3D(#{},$,$);\n\
#{}=IFCCARTESIANPOINT(({x:?},0.,0.));\n", id + 1, id + 1, id + 2, id + 2)
}

/// Item `#root` through the production walk.
fn walk(data: &str, root: u32) -> (Mesh, Vec<BoolFailure>) {
    let mut decoder = EntityDecoder::new(data);
    let entity = decoder.decode_by_id(root).expect("the item decodes");
    let processor = BooleanClippingProcessor::new();
    let mesh = processor.process(&entity, &mut decoder, &IfcSchema::new(), Default::default());
    (mesh.expect("the item meshes"), processor.take_failures())
}

/// The same through the construction graph.
fn graph(data: &str, root: u32) -> (Mesh, Vec<BoolFailure>) {
    let batch = GeometryRouter::new()
        .plan_construction_items(&mut EntityDecoder::new(data), &[root], 1)
        .expect("the item plans");
    let mut result = batch.evaluate().expect("the item meshes");
    (result.definitions.remove(0), result.diagnostics.remove(0))
}

/// The host stays whole, and the emptied operand is on record iff `lost`.
fn assert_recorded(what: &str, (mesh, failures): (Mesh, Vec<BoolFailure>), lost: bool) {
    assert_eq!(mesh.triangle_count(), 12, "{what}: the host stays whole");
    let reasons: Vec<_> = failures.iter().map(|failure| failure.reason.clone()).collect();
    let expected = if lost { vec![BoolFailureReason::EmptyOperand] } else { Vec::new() };
    assert_eq!(reasons, expected, "{what}");
}

/// `#1 - (inner)` through both evaluators, `inner` over `solids` and
/// [`TWO_BLOCKS`]: whether the emptied `inner` is on record.
fn assert_cutter(what: &str, solids: &str, inner: &str, lost: bool) {
    let data = format!("{TWO_BLOCKS}{solids}#10=IFCBOOLEANRESULT(.{inner});\n\
#11=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#10);\n");
    assert_recorded(&format!("{what}, walk"), walk(&data, 11), lost);
    assert_recorded(&format!("{what}, graph"), graph(&data, 11), lost);
}

/// A closed shell `#first` as a faceted brep `#id`.
fn brep(id: u32, first: u32, corners: &[[f64; 3]], faces: &[&[u32]]) -> String {
    format!("{}#{id}=IFCFACETEDBREP(#{first});\n", shell(first, corners, faces))
}

fn shell(first: u32, corners: &[[f64; 3]], faces: &[&[u32]]) -> String {
    let mut out = String::new();
    for (i, [x, y, z]) in (1_u32..).zip(corners) {
        out += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));\n", first + i);
    }
    let mut ids = Vec::new();
    for (k, face) in (0_u32..).zip(faces) {
        let id = first + 20 + 3 * k;
        let loop_: Vec<_> = face.iter().map(|i| format!("#{}", first + 1 + i)).collect();
        out += &format!("#{id}=IFCPOLYLOOP(({}));\n#{}=IFCFACEOUTERBOUND(#{id},.T.);\n#{}=IFCFACE((#{}));\n",
            loop_.join(","), id + 1, id + 2, id + 1);
        ids.push(format!("#{}", id + 2));
    }
    out + &format!("#{first}=IFCCLOSEDSHELL(({}));\n", ids.join(","))
}

/// The corners of a box, x running fastest, and its faces but for the top.
fn box_corners(lo: [f64; 3], hi: [f64; 3]) -> Vec<[f64; 3]> {
    (0..8).map(|i| [0, 1, 2].map(|k| if i >> k & 1 == 0 { lo[k] } else { hi[k] })).collect()
}
const SIDES: [&[u32]; 5] = [&[0, 2, 3, 1], &[0, 1, 5, 4], &[1, 3, 7, 5], &[3, 2, 6, 7], &[2, 0, 4, 6]];
const TOP: &[u32] = &[4, 5, 7, 6];

/// The unit cube with corner 8 in the middle of its top, `rise` above it.
fn fan_topped(id: u32, first: u32, rise: f64) -> String {
    let mut corners = box_corners([0.0; 3], [1.0; 3]);
    corners.push([0.5, 0.5, 1.0 + rise]);
    brep(id, first, &corners, &[&SIDES[..], &[&[4, 5, 8], &[5, 7, 8], &[7, 6, 8], &[6, 4, 8]]].concat())
}

/// Solids that meet in a face, lie apart or lie one inside the other leave
/// nothing as authored, on the kernel's grid of 2^-16 or off it.
#[test]
fn issue_14799_operands_that_prove_an_empty_result_leave_no_record() {
    let box_brep = |lo, hi| brep(50, 300, &box_corners(lo, hi), &[&SIDES[..], &[TOP]].concat());
    // Turned by 45 degrees beside a corner of #1: the boxes around them overlap.
    let turned = brep(50, 300, &[[1.9, 0.2, 0.0], [2.9, 1.2, 0.0], [0.9, 1.2, 0.0], [1.9, 2.2, 0.0],
        [1.9, 0.2, 1.0], [2.9, 1.2, 1.0], [0.9, 1.2, 1.0], [1.9, 2.2, 1.0]], &[&SIDES[..], &[TOP]].concat());
    for (what, solids, inner) in [
        ("touching", block(50, 1.0, 1.0), "INTERSECTION.,#1,#50"),
        ("apart", block(50, 1.1, 1.0), "INTERSECTION.,#1,#50"),
        ("apart across a tilted plane", turned, "INTERSECTION.,#1,#50"),
        ("inside", box_brep([-0.1; 3], [1.1; 3]), "DIFFERENCE.,#1,#50"),
        ("the same solid", String::new(), "DIFFERENCE.,#1,#1"),
        ("an equal fan on top", fan_topped(50, 300, 0.0), "DIFFERENCE.,#1,#50"),
    ] {
        assert_cutter(what, &solids, inner, false);
    }
}

/// The kernel cuts on a grid and takes faces within a tolerance for one. What
/// only that erased was there in the file.
#[test]
fn issue_14799_a_rest_only_the_kernel_erases_is_recorded() {
    let rise = 2.0_f64.powi(-23);
    let fans = fan_topped(50, 300, rise) + &fan_topped(60, 400, 0.0);
    for (what, solids, inner) in [
        // 5 micrometres of overlap between x = 0.999995 and 1.
        ("overlap below the grid", block(50, 0.999995, 1.0), "INTERSECTION.,#1,#50"),
        // A layer of two f32 steps is within the operands' rounding.
        (
            "layer in the weld",
            block(50, -1.0, 2.0 - 2.0_f64.powi(-23)),
            "DIFFERENCE.,#1,#50",
        ),
        // A pyramid one f32 step high over the same outline.
        ("pyramid in the near band", fans, "DIFFERENCE.,#50,#60"),
    ] {
        assert_cutter(what, &solids, inner, true);
    }
}

/// One face of a cube takes a corner that is 2^-16 off the one the other faces
/// share. That shell is open, though every coarser test calls it closed, so its
/// emptied result proves nothing.
#[test]
fn issue_14799_an_open_operand_proves_nothing() {
    let mut corners = box_corners([0.0; 3], [1.0; 3]);
    corners.push([0.0, 0.0, 2.0_f64.powi(-16)]);
    let mut faces = [&SIDES[..], &[TOP]].concat();
    faces[1] = &[8, 1, 5, 4];
    let split = brep(50, 300, &corners, &faces);
    let around = brep(60, 400, &box_corners([-1.0; 3], [2.0; 3]), &[&SIDES[..], &[TOP]].concat());
    assert_cutter("inside a box", &(split.clone() + &around), "DIFFERENCE.,#50,#60", true);
    assert_cutter("beside a block", &split, "INTERSECTION.,#50,#2", true);
}

/// Two shells around the host in one cutter: a ray from the host leaves through
/// both, so the host is outside the cutter, on the inner side of every face.
#[test]
fn issue_14799_a_cutter_that_wraps_the_host_twice_proves_nothing() {
    let near = 2.0_f64.powi(-20);
    let mut corners = box_corners([-1.0; 3], [2.0; 3]);
    corners.extend(box_corners([-near; 3], [1.0 + near; 3]));
    let faces = [&SIDES[..], &[TOP]].concat();
    let inner: Vec<Vec<u32>> = faces.iter().map(|face| face.iter().map(|i| i + 8).collect()).collect();
    let both: Vec<&[u32]> = faces.iter().copied().chain(inner.iter().map(Vec::as_slice)).collect();
    assert_cutter("two shells", &brep(50, 300, &corners, &both), "DIFFERENCE.,#1,#50", true);
}

/// A plane explains an emptied host only when the host is closed and rounding
/// cannot have put a corner on the wrong side. Half-spaces are not in the graph.
#[test]
fn issue_14799_a_plane_explains_only_what_it_surely_takes() {
    let faces = [&SIDES[..], &[TOP]].concat();
    let whole = brep(70, 500, &box_corners([0.0; 3], [1.0; 3]), &faces);
    let mut corners = box_corners([0.0; 3], [1.0; 3]);
    corners.push([0.0, 0.0, 2.0_f64.powi(-16)]);
    let mut split = faces;
    split[1] = &[8, 1, 5, 4];
    let split = brep(50, 300, &corners, &split);
    for (what, id, at, [axis, x], flag, lost) in [
        ("below a closed host", 70, "0.,0.,-1.", ["0.,0.,1.", "1.,0.,0."], "F", false),
        ("tilted, clear of a closed host", 70, "0.,0.,4.", ["1.,1.,1.", "1.,0.,0."], "T", false),
        ("below an open host", 50, "0.,0.,-1.", ["0.,0.,1.", "1.,0.,0."], "F", true),
        // The file keeps x >= 0.5, but an Axis this short is read as +Z.
        ("with a replaced axis", 70, "0.5,0.,2.", ["1.E-10,0.,0.", "0.,1.,0."], "T", true),
        // x + y + z > 2 stays, a sixth of the cube, but the far point hides it.
        ("through a far point", 70, "1.E18,-1.E18,2.", ["1.,1.,1.", "1.,0.,0."], "T", true),
    ] {
        let data = format!("{TWO_BLOCKS}{split}{whole}#18=IFCDIRECTION(({x}));\n#19=IFCDIRECTION(({axis}));\n\
#20=IFCCARTESIANPOINT(({at}));\n#21=IFCAXIS2PLACEMENT3D(#20,#19,#18);\n#22=IFCPLANE(#21);\n#23=IFCHALFSPACESOLID(#22,.{flag}.);\n\
#10=IFCBOOLEANRESULT(.DIFFERENCE.,#{id},#23);\n#11=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#10);\n");
        assert_recorded(what, walk(&data, 11), lost);
    }
}

/// The same for the frame of a solid. As the file has it, block #50 crosses #1;
/// with the direction that replaces the unusable one it stands clear of it.
#[test]
fn issue_14799_a_solid_with_a_replaced_axis_proves_nothing() {
    for (what, frame, lost) in [
        ("given directions", "#53,#54", false),
        ("a short Axis", "#55,#54", true),
        ("a parallel RefDirection", "#53,#53", true),
        // Absent directions have a meaning in IFC.
        ("no RefDirection", "#56,$", false),
    ] {
        let block = format!("#50=IFCBLOCK(#51,1.,1.,4.);\n#51=IFCAXIS2PLACEMENT3D(#52,{frame});\n\
#52=IFCCARTESIANPOINT((-2.,0.,0.));\n#53=IFCDIRECTION((0.,0.,1.));\n#54=IFCDIRECTION((0.,1.,0.));\n\
#55=IFCDIRECTION((1.E-10,0.,0.));\n#56=IFCDIRECTION((-1.,0.,0.));\n");
        assert_cutter(what, &block, "INTERSECTION.,#1,#50", lost);
    }
    // The only solid of an IfcCsgSolid is read on a way of its own.
    for (what, axis, lost) in [("given directions", "0.,0.,1.", false), ("a short Axis", "-1.E-10,0.,0.", true)] {
        let csg = format!("#50=IFCCSGSOLID(#51);\n#51=IFCBLOCK(#52,1.,1.,3.);\n#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);\n\
#53=IFCCARTESIANPOINT((3.,0.,1.));\n#54=IFCDIRECTION(({axis}));\n#55=IFCDIRECTION((0.,1.,0.));\n");
        assert_cutter(&format!("{what} in an IfcCsgSolid"), &csg, "INTERSECTION.,#1,#50", lost);
    }
}

/// The same for the operator of a derived profile: turned by the short Axis1 as
/// the file has it, the 4 x 1 bar crosses #1; read along +X it lies beside it.
#[test]
fn issue_14799_a_profile_with_a_replaced_operator_axis_proves_nothing() {
    for (what, axes, lost) in [
        ("a given Axis1", "#57,$", false),
        ("no axes", "$,$", false),
        ("both axes", "#57,#59", false),
        ("a short Axis1", "#58,$", true),
        ("an Axis2 along Axis1", "#57,#57", true),
    ] {
        let bar = format!("#50=IFCEXTRUDEDAREASOLID(#51,$,#52,1.);\n#51=IFCDERIVEDPROFILEDEF(.AREA.,$,#53,#54,$);\n\
#52=IFCDIRECTION((0.,0.,1.));\n#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,1.);\n\
#54=IFCCARTESIANTRANSFORMATIONOPERATOR2D({axes},#55,$);\n#55=IFCCARTESIANPOINT((0.5,2.));\n\
#57=IFCDIRECTION((1.,0.));\n#58=IFCDIRECTION((0.,1.E-10));\n#59=IFCDIRECTION((0.,1.));\n");
        assert_cutter(what, &bar, "INTERSECTION.,#1,#50", lost);
    }
}

/// A cut that leaves something can have erased a thin part with it, and no later
/// step can see that: `#1 * #50` ends 5 micrometres before the file's solid.
#[test]
fn issue_14799_an_operand_emptied_after_a_cut_is_recorded() {
    let solids = format!("{}{}#9=IFCBOOLEANRESULT(.INTERSECTION.,#1,#50);\n", block(50, 0.0, 0.500005), block(60, 0.5, 1.0));
    assert_cutter("after an intersection", &solids, "INTERSECTION.,#9,#60", true);
    // The voids of a brep are cut from it as a group of their own.
    let solids = format!("{}{}#90=IFCFACETEDBREPWITHVOIDS(#300,(#400));\n",
        shell(300, &box_corners([-1.0, 0.0, 0.0], [0.0, 1.0, 1.0]), &[&SIDES[..], &[TOP]].concat()),
        shell(400, &box_corners([-0.75, 0.25, 0.25], [-0.25, 0.75, 0.75]), &[&SIDES[..], &[TOP]].concat()));
    assert_cutter("after the voids of a brep", &solids, "INTERSECTION.,#1,#90", true);
}

/// The same after half-space cuts: a plane, one whose section stays open, one
/// bounded prism, and two of them cut as a group.
#[test]
fn issue_14799_an_operand_emptied_after_a_half_space_is_recorded() {
    let corner = |id: u32, x: f64| format!("#{id}=IFCCARTESIANPOINT(({x:?},-1.));\n#{}=IFCCARTESIANPOINT(({:?},-1.));\n\
#{}=IFCCARTESIANPOINT(({:?},2.));\n#{}=IFCCARTESIANPOINT(({x:?},2.));\n#{}=IFCPOLYLINE((#{id},#{},#{},#{},#{id}));\n\
#{}=IFCPOLYGONALBOUNDEDHALFSPACE(#24,.F.,#21,#{});\n",
        id + 1, x + 1.25, id + 2, x + 1.25, id + 3, id + 4, id + 1, id + 2, id + 3, id + 5, id + 4);
    let data = format!("{TWO_BLOCKS}#20=IFCCARTESIANPOINT((0.,0.,0.));\n#21=IFCAXIS2PLACEMENT3D(#20,$,$);\n\
#22=IFCCARTESIANPOINT((0.,0.,0.5));\n#23=IFCAXIS2PLACEMENT3D(#22,$,$);\n#24=IFCPLANE(#23);\n\
#25=IFCHALFSPACESOLID(#24,.F.);\n{}{}\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#25);\n#51=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#35);\n\
#52=IFCBOOLEANRESULT(.DIFFERENCE.,#51,#45);\n", corner(30, -1.0), corner(40, 0.625));
    for (what, cut, failed) in [("a plane", 50, None), ("an open section", 50, Some(0)),
        ("a bounded prism", 51, None), ("a group", 52, None)] {
        let data = format!("{data}#60=IFCBOOLEANRESULT(.INTERSECTION.,#{cut},#2);\n\
#61=IFCBOOLEANRESULT(.DIFFERENCE.,#2,#60);\n");
        force_cdt_fail_on_ring_for_test(failed);
        let result = walk(&data, 61);
        force_cdt_fail_on_ring_for_test(None);
        assert_recorded(what, result, true);
    }
}
