// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14115: an area profile whose `IfcCompositeCurve` mixes
//! `IfcIndexedPolyCurve` segments with an `IfcRationalBSplineCurveWithKnots`
//! (an arc written as a NURBS, as a desktop authoring tool exports it) did not
//! read, and because that extrusion was a DIFFERENCE cutter, its `Err` dropped
//! the whole boolean, host included.
//!
//! Every case meshes through the public router and asserts the enclosed
//! VOLUME. The host is a 4 x 4 x 1 box (x, y in [-2, 2], z in [0, 1]; volume
//! 16). The cutter profile is the square x, y in [1, 3] whose corner towards
//! the origin is rounded by a quarter circle of radius 1 about (2, 2), from
//! (1, 2) to (2, 1). Inside the host it removes exactly that quarter disc, so
//! the cut box has volume 16 - pi/4. A dropped element (no mesh), an uncut
//! host (16) and the arc read as its chord (15.5) are three different numbers.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter, Mesh, TessellationQuality};
use std::f64::consts::FRAC_PI_4;

/// The host box `#6`, the shared directions and the identity placement `#4`.
const HOST: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.);\n\
#6=IFCEXTRUDEDAREASOLID(#5,#4,#2,1.);\n";

/// The rounded-corner cutter `#45`: polyline, rational quadratic arc (weight
/// cos 45 deg), polyline, extruded from z = -1 through z = 2 so it pierces
/// the host without sharing a face with it.
const CUTTER: &str = "#30=IFCCARTESIANPOINTLIST2D(((3.,1.),(3.,3.),(1.,3.),(1.,2.)));\n\
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((1.,2.));\n\
#33=IFCCARTESIANPOINT((1.,1.));\n\
#34=IFCCARTESIANPOINT((2.,1.));\n\
#35=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#32,#33,#34),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,1.),\
.PIECEWISE_BEZIER_KNOTS.,(1.,0.707106781186548,1.));\n\
#36=IFCCARTESIANPOINTLIST2D(((2.,1.),(3.,1.)));\n\
#37=IFCINDEXEDPOLYCURVE(#36,$,.F.);\n\
#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n\
#39=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#35);\n\
#40=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#37);\n\
#41=IFCCOMPOSITECURVE((#38,#39,#40),.F.);\n\
#42=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#41);\n\
#43=IFCCARTESIANPOINT((0.,0.,-1.));\n\
#44=IFCAXIS2PLACEMENT3D(#43,#2,#3);\n\
#45=IFCEXTRUDEDAREASOLID(#42,#44,#2,3.);\n";

/// A cutter no processor can mesh: its profile's B-spline names a control
/// point that is not in the file, which the B-spline reader refuses (#7687)
/// rather than drawing a different curve.
const BROKEN_CUTTER: &str = "#52=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#32,#99,#34),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,1.),\
.PIECEWISE_BEZIER_KNOTS.,(1.,0.707106781186548,1.));\n\
#53=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#52);\n\
#54=IFCCOMPOSITECURVE((#38,#53,#40),.F.);\n\
#55=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#54);\n\
#56=IFCEXTRUDEDAREASOLID(#55,#44,#2,3.);\n";

/// The cutter profile's area: the 2 x 2 square less the part of its
/// [1, 2] x [1, 2] corner cell outside the quarter disc (1 - pi/4).
const CUTTER_AREA: f64 = 3.0 + FRAC_PI_4;

struct Meshed {
    result: ifc_lite_geometry::Result<Mesh>,
    failures: Vec<BoolFailureReason>,
}

impl Meshed {
    fn volume(&self) -> f64 {
        let mesh = self.result.as_ref().unwrap_or_else(|error| {
            panic!("the item must mesh, not error: {error}; failures {:?}", self.failures)
        });
        // An open mesh has no volume to compare. Corners are one within a
        // millimetre; a triangle that collapses at that grid bounds nothing.
        let ledger = EdgeLedger::build(mesh, VertexKey::GridMul(1.0e3), Degenerate::SkipTriangle);
        assert!(!ledger.is_empty() && ledger.directed_closed(), "the mesh is not closed; failures {:?}", self.failures);
        mesh_volume(mesh)
    }

    fn assert_volume(&self, expected: f64, tol: f64, what: &str) {
        let volume = self.volume();
        assert!(
            (volume - expected).abs() < tol,
            "{what}: volume {volume}, expected {expected}; failures {:?}",
            self.failures
        );
    }

    fn unsupported(&self) -> usize {
        self.failures.iter().filter(|r| matches!(r, BoolFailureReason::UnsupportedOperand(_))).count()
    }
}

/// Mesh representation item `#id` of `data` through a fresh router.
fn mesh_item(data: &str, id: u32) -> Meshed {
    mesh_item_at(data, id, TessellationQuality::Medium)
}

fn mesh_item_at(data: &str, id: u32, quality: TessellationQuality) -> Meshed {
    let mut decoder = EntityDecoder::new(data);
    let entity = decoder.decode_by_id(id).expect("the item decodes");
    let mut router = GeometryRouter::new();
    router.set_tessellation_quality(quality);
    let result = router.process_representation_item(&entity, &mut decoder);
    let failures = router.take_csg_failures().into_values().flatten().map(|f| f.reason).collect();
    Meshed { result, failures }
}

/// The sampled arc is a chord polygon inscribed in the circle, so the cutter
/// is slightly smaller than the true one; this bounds that loss well below
/// the 0.285 m^3 a straight-chord reading of the arc would lose.
const ARC_TOL: f64 = 0.01;

#[test]
fn issue_14115_rational_bspline_segment_reads_in_an_area_profile() {
    let data = format!("{HOST}{CUTTER}");
    mesh_item(&data, 45).assert_volume(CUTTER_AREA * 3.0, ARC_TOL * 3.0, "rational B-spline profile extrusion");
}

#[test]
fn issue_14115_polynomial_bspline_segment_reads_in_an_area_profile() {
    // The same control polygon without weights is a parabola. Its segment
    // adds 2/3 of the control triangle (area 1/2) to the chorded square
    // (area 4 - 1/2): 3.5 + 1/3.
    let data = format!(
        "{HOST}{CUTTER}#60=IFCBSPLINECURVEWITHKNOTS(2,(#32,#33,#34),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),\
.PIECEWISE_BEZIER_KNOTS.);\n\
#61=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#60);\n\
#62=IFCCOMPOSITECURVE((#38,#61,#40),.F.);\n\
#63=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#62);\n\
#64=IFCEXTRUDEDAREASOLID(#63,#4,#2,1.);\n"
    );
    mesh_item(&data, 64).assert_volume(3.5 + 1.0 / 3.0, ARC_TOL, "polynomial B-spline profile extrusion");
}

#[test]
fn issue_14115_a_trimmed_bspline_segment_still_refuses_rather_than_drop_its_trims() {
    // Reading the basis curve whole would silently ignore Trim1/Trim2.
    let data = format!(
        "{HOST}{CUTTER}#70=IFCTRIMMEDCURVE(#35,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(0.5)),.T.,.PARAMETER.);\n\
#71=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#70);\n\
#72=IFCCOMPOSITECURVE((#38,#71,#40),.F.);\n\
#73=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#72);\n\
#74=IFCEXTRUDEDAREASOLID(#73,#4,#2,1.);\n\
#75=IFCTRIMMEDCURVE(#41,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.);\n\
#76=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#75);\n\
#77=IFCEXTRUDEDAREASOLID(#76,#4,#2,1.);\n"
    );
    assert!(mesh_item(&data, 74).result.is_err(), "a trimmed B-spline profile segment is not read");
    // Nor is a trimmed composite holding one: its basis would be read whole.
    assert!(mesh_item(&data, 77).result.is_err(), "a trimmed composite with a B-spline segment is not read");
}

#[test]
fn issue_14115_csg_difference_cuts_the_bspline_notch() {
    let data = format!("{HOST}{CUTTER}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#45);\n#47=IFCCSGSOLID(#46);\n");
    let meshed = mesh_item(&data, 47);
    meshed.assert_volume(16.0 - FRAC_PI_4, ARC_TOL, "box minus the rounded cutter");
    assert!(meshed.failures.is_empty(), "{:?}", meshed.failures);
}

#[test]
fn issue_14115_an_unmeshable_cutter_keeps_its_host_on_record() {
    let data = format!("{HOST}{CUTTER}{BROKEN_CUTTER}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#56);\n");
    let meshed = mesh_item(&data, 46);
    meshed.assert_volume(16.0, 1e-6, "uncut host");
    // One dropped step, one record (#3821): no EmptyOperand consequence.
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);
}

#[test]
fn issue_14115_the_other_cuts_of_the_tree_still_apply() {
    // The shape of the reported column: an IfcCsgSolid over a DIFFERENCE
    // chain where one cutter does not mesh and another does.
    let data = format!(
        "{HOST}{CUTTER}{BROKEN_CUTTER}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#56);\n\
#47=IFCBOOLEANRESULT(.DIFFERENCE.,#46,#45);\n#48=IFCCSGSOLID(#47);\n"
    );
    let meshed = mesh_item(&data, 48);
    meshed.assert_volume(16.0 - FRAC_PI_4, ARC_TOL, "host cut by the meshable cutter only");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);
}

#[test]
fn issue_14115_union_and_intersection_with_an_unmeshable_operand() {
    // UNION(A, nothing) = A; INTERSECTION(A, nothing) = nothing. Both on record.
    let union = format!("{HOST}{CUTTER}{BROKEN_CUTTER}#46=IFCBOOLEANRESULT(.UNION.,#6,#56);\n");
    let meshed = mesh_item(&union, 46);
    meshed.assert_volume(16.0, 1e-6, "union keeps the first operand");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);

    let intersection = format!("{HOST}{CUTTER}{BROKEN_CUTTER}#46=IFCBOOLEANRESULT(.INTERSECTION.,#6,#56);\n");
    let meshed = mesh_item(&intersection, 46);
    let empty = meshed.result.as_ref().map(Mesh::is_empty);
    assert!(matches!(empty, Ok(true)), "intersection with nothing is empty, not an error: {:?}", meshed.failures);
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);
}

#[test]
fn issue_14115_an_unmeshable_base_operand_still_fails_the_item() {
    // There is no host to keep when the FIRST operand does not mesh.
    let data = format!("{HOST}{CUTTER}{BROKEN_CUTTER}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#56,#6);\n");
    assert!(mesh_item(&data, 46).result.is_err());
}

#[test]
fn issue_14115_a_3d_bspline_curve_is_never_flattened() {
    // The 2D profile reader now reads B-splines, and the 3D sampler's
    // fallbacks go through it: bare, and as the basis of a trimmed curve over
    // a composite. Only an area profile may read one; here it would come back
    // projected to z = 0, so the 3D sampler must keep refusing it.
    let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCCARTESIANPOINT((1.,0.,1.));\n\
#3=IFCCARTESIANPOINT((2.,0.,2.));\n\
#4=IFCBSPLINECURVEWITHKNOTS(2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.PIECEWISE_BEZIER_KNOTS.);\n\
#5=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4);\n\
#6=IFCCOMPOSITECURVE((#5),.F.);\n\
#7=IFCTRIMMEDCURVE(#6,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);\n";
    let sampler = ifc_lite_geometry::ProfileProcessor::new(ifc_lite_core::IfcSchema::new());
    for id in [4, 7] {
        let mut decoder = EntityDecoder::new(data);
        let curve = decoder.decode_by_id(id).expect("the curve decodes");
        let sampled = sampler.get_curve_points(&curve, &mut decoder, ifc_lite_geometry::TessellationQuality::Medium);
        assert!(sampled.is_err(), "#{id}: a 3D B-spline must not be flattened to z = 0: {sampled:?}");
    }
}

#[test]
fn issue_14115_a_bspline_profile_gets_no_finer_above_medium() {
    // Profile arcs cap at Medium: denser caps only add earcut slivers (#976).
    let data = format!("{HOST}{CUTTER}");
    let vertices = |quality| {
        let mut decoder = EntityDecoder::new(&data);
        let entity = decoder.decode_by_id(45).expect("the item decodes");
        let mut router = GeometryRouter::new();
        router.set_tessellation_quality(quality);
        router.process_representation_item(&entity, &mut decoder).expect("the cutter meshes").vertex_count()
    };
    use ifc_lite_geometry::TessellationQuality::{Highest, Medium};
    assert_eq!(vertices(Highest), vertices(Medium));
}

#[test]
fn issue_14115_an_unmeshable_operand_nested_in_a_cutter_keeps_the_host() {
    // The broken extrusion is the BASE of a boolean that is itself the
    // cutter, directly and through an IfcCsgSolid: still a cutter that
    // cannot mesh, so the host stays, with one record.
    for cutter in ["#57", "#58"] {
        let data = format!(
            "{HOST}{CUTTER}{BROKEN_CUTTER}#57=IFCBOOLEANRESULT(.DIFFERENCE.,#56,#45);\n#58=IFCCSGSOLID(#57);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,{cutter});\n"
        );
        let meshed = mesh_item(&data, 46);
        meshed.assert_volume(16.0, 1e-6, cutter);
        // One dropped step, one record.
        assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);
    }
}

#[test]
fn issue_14115_a_cutter_with_an_unmeshable_hole_is_dropped_whole() {
    // The cutter is #45 less the broken extrusion. Dropping only the broken
    // part would cut all of #45, more than the file removes; the host stays
    // whole instead, with one record.
    let data = format!(
        "{HOST}{CUTTER}{BROKEN_CUTTER}#57=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#56);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"
    );
    let meshed = mesh_item(&data, 46);
    meshed.assert_volume(16.0, 1e-6, "host not over-cut");
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);

    // What the dropped cutter's subtree recorded goes with it: here an
    // unsupported surface its inner step dropped. One cutter, one record.
    let data = format!(
        "{HOST}{CUTTER}{BROKEN_CUTTER}#78=IFCSURFACEOFLINEAREXTRUSION(#42,#44,#2,1.);\n\
#79=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#78);\n#57=IFCBOOLEANRESULT(.DIFFERENCE.,#79,#56);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"
    );
    let meshed = mesh_item(&data, 46);
    meshed.assert_volume(16.0, 1e-6, "host not over-cut");
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);
}

#[test]
fn issue_14115_only_the_unmeshable_operand_drops_where_that_cannot_over_cut() {
    let item = |tail: &str| mesh_item(&format!("{HOST}{CUTTER}{BROKEN_CUTTER}{tail}"), 46);
    // The cutter is #45 plus the broken extrusion: it still cuts #45.
    let meshed = item("#57=IFCBOOLEANRESULT(.UNION.,#45,#56);\n#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n");
    meshed.assert_volume(16.0 - FRAC_PI_4, ARC_TOL, "host cut by the meshable part of the cutter");
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);

    // An added solid with an unmeshable hole is added whole: the host is not
    // cut, so nothing is over-cut. Host 16 plus #45 (3 + pi/4) * 3 less
    // their pi/4 overlap.
    let meshed = item("#57=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#56);\n#46=IFCBOOLEANRESULT(.UNION.,#6,#57);\n");
    meshed.assert_volume(25.0 + 2.0 * FRAC_PI_4, ARC_TOL * 3.0, "host plus the solid without its hole");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);

    // With no DIFFERENCE around it, a union only loses the solid that did
    // not mesh: #45 is still added.
    let meshed = item("#57=IFCBOOLEANRESULT(.UNION.,#45,#56);\n#46=IFCBOOLEANRESULT(.UNION.,#6,#57);\n");
    meshed.assert_volume(25.0 + 2.0 * FRAC_PI_4, ARC_TOL * 3.0, "host plus the meshable added solid");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);

    // Two DIFFERENCEs around the broken step flip twice: dropping only it
    // under-cuts. The cutter is a 5 x 5 box less #45, so the host keeps
    // exactly its overlap with #45 (pi/4); emptying the middle step instead
    // would cut the host away entirely.
    let meshed = item(
        "#91=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,5.,5.);\n#90=IFCEXTRUDEDAREASOLID(#91,#44,#2,3.);\n\
#58=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#56);\n#57=IFCBOOLEANRESULT(.DIFFERENCE.,#90,#58);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n",
    );
    meshed.assert_volume(FRAC_PI_4, ARC_TOL, "host less (box less #45)");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);
}

#[test]
fn issue_14115_an_unmeshable_first_operand_in_a_cutter_drops_alone_too() {
    // The cases above with the broken extrusion as the BASE: a union gives
    // the same cut whichever of its operands does not mesh.
    let one = vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())];
    let check = |tail: &str, volume: f64, tol: f64, what: &str| {
        let meshed = mesh_item(&format!("{HOST}{CUTTER}{BROKEN_CUTTER}{tail}"), 46);
        meshed.assert_volume(volume, tol, what);
        assert_eq!(meshed.failures, one, "{what}");
    };
    let cut = 16.0 - FRAC_PI_4;
    let union = "#57=IFCBOOLEANRESULT(.UNION.,#56,#45);\n";
    check(&format!("{union}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"), cut, ARC_TOL, "union cutter");
    check(
        &format!("{union}#58=IFCCSGSOLID(#57);\n#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#58);\n"),
        cut, ARC_TOL, "union cutter in a CSG solid",
    );
    // The base of a longer spine, and of a boolean that is itself a base:
    // nothing less #6 is nothing, and the union still adds #45.
    let less = "#58=IFCBOOLEANRESULT(.DIFFERENCE.,#56,#6);\n";
    check(
        &format!("{less}#57=IFCBOOLEANRESULT(.UNION.,#58,#45);\n#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"),
        cut, ARC_TOL, "longer spine",
    );
    check(
        &format!("{less}#59=IFCCSGSOLID(#58);\n#57=IFCBOOLEANRESULT(.UNION.,#59,#45);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"),
        cut, ARC_TOL, "nested base",
    );
    // Added, not cut: #45 joins the host.
    let meshed = mesh_item(&format!("{HOST}{CUTTER}{BROKEN_CUTTER}{union}#46=IFCBOOLEANRESULT(.UNION.,#6,#57);\n"), 46);
    meshed.assert_volume(25.0 + 2.0 * FRAC_PI_4, ARC_TOL * 3.0, "added union");
    assert_eq!(meshed.unsupported(), 1, "{:?}", meshed.failures);
    // A hole whose union lost a part is too small, so its cutter would cut
    // too much: the whole cutter goes, whichever operand is broken.
    for hole in ["#56,#45", "#45,#56"] {
        check(
            &format!("#91=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,5.,5.);\n#90=IFCEXTRUDEDAREASOLID(#91,#44,#2,3.);\n\
#58=IFCBOOLEANRESULT(.UNION.,{hole});\n#57=IFCBOOLEANRESULT(.DIFFERENCE.,#90,#58);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#57);\n"),
            16.0, 1e-6, hole,
        );
    }
}

#[test]
fn issue_14115_a_csg_cutter_whose_root_does_not_mesh_keeps_the_host() {
    // `resolve_tree_root` refuses an IfcRightCircularCylinder root.
    let data = format!(
        "{HOST}#59=IFCRIGHTCIRCULARCYLINDER(#4,3.,0.5);\n#60=IFCCSGSOLID(#59);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#60);\n"
    );
    let meshed = mesh_item(&data, 46);
    meshed.assert_volume(16.0, 1e-6, "uncut host");
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcCsgSolid".into())]);
}

#[test]
fn issue_14115_a_bspline_whose_knots_do_not_fit_its_points_refuses_the_profile() {
    // None is a knot vector of three control points at this degree by the
    // schema's rule. Most still index some parameter domain, so they would
    // sample to another curve and a cutter would remove another area.
    for (degree, multiplicities, knots) in [
        (2, "(4,3)", "(0.,1.)"),
        (2, "(3,4)", "(0.,1.)"),
        (2, "(3,2)", "(0.,1.)"),
        (2, "(4,2)", "(0.,1.)"),
        (2, "(2,2,2)", "(0.,1.,2.)"),
        (2, "(3,3)", "(1.,0.)"),
        (2, "(3,3)", "(0.,0.)"),
        (1, "(2,2,1)", "(0.,0.5,1.)"),
        (1, "(1,2,2)", "(0.,0.5,1.)"),
        (0, "(1,1,1,1)", "(0.,0.3,0.6,1.)"),
        (2, "(3,0,3)", "(0.,0.5,1.)"),
        (2, "(3,-1,3)", "(0.,0.5,1.)"),
    ] {
        let data = format!(
            "{HOST}{CUTTER}#60=IFCBSPLINECURVEWITHKNOTS({degree},(#32,#33,#34),.UNSPECIFIED.,.F.,.F.,{multiplicities},{knots},\
.UNSPECIFIED.);\n\
#61=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#60);\n\
#62=IFCCOMPOSITECURVE((#38,#61,#40),.F.);\n\
#63=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#62);\n\
#64=IFCEXTRUDEDAREASOLID(#63,#44,#2,3.);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#64);\n"
        );
        let what = format!("degree {degree}, multiplicities {multiplicities}, knots {knots}");
        assert!(mesh_item(&data, 64).result.is_err(), "{what}");
        let meshed = mesh_item(&data, 46);
        meshed.assert_volume(16.0, 1e-6, &what);
        assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())], "{what}");
    }
}

/// The sums of huge weights overflowed. The points were not finite, and the
/// sampler skips a NaN, so the curve kept only its two ends and read as the
/// straight line between them.
#[test]
fn issue_14115_a_bspline_with_huge_weights_reads_as_written() {
    // A rectangle whose lower side bulges down by a cubic, extruded 1.
    let solid = |size: f64, weights: &str| {
        let data = format!(
            "{HOST}#30=IFCCARTESIANPOINTLIST2D((({size:?},0.),({size:?},{size:?}),(-{size:?},{size:?}),(-{size:?},0.)));\n\
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((-{size:?},0.));\n#33=IFCCARTESIANPOINT((-{size:?},-{size:?}));\n\
#34=IFCCARTESIANPOINT(({size:?},-{size:?}));\n#35=IFCCARTESIANPOINT(({size:?},0.));\n\
#36=IFCRATIONALBSPLINECURVEWITHKNOTS(3,(#32,#33,#34,#35),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.,{weights});\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
        );
        mesh_item(&data, 41)
    };
    // The rectangle's 2 size^2 and the bulge's 1.2 size^2.
    solid(1000.0, "(1.,1.,1.,1.)").assert_volume(3.2e6, 10.0, "ordinary weights");
    // The two inner control points outweigh the ends, so far that the curve
    // is its control polygon: 2 size^2 above the ends and as much below.
    for size in [10.0, 1000.0] {
        solid(size, "(1.,1.E308,1.E308,1.)").assert_volume(4.0 * size * size, 0.01 * size, "heavy inner points");
    }
    // One end outweighs the rest, and the curve is the line between the ends.
    for weights in ["(1.E308,1.,1.,1.)", "(1.,1.,1.,1.E308)"] {
        solid(1000.0, weights).assert_volume(2.0e6, 10.0, weights);
    }
}

/// Two control points with huge weights act only on 0.51..0.55, between the
/// samples at 0.5 and 0.5625: the segment read as the straight line its
/// samples lie on. The curve leaves y = 0 at x = 1 + 0.51 / 0.52, runs along
/// the polygon through both points and comes back at x = 5 + 0.01 / 0.46.
#[test]
fn issue_14115_heavy_control_points_between_samples_are_not_missed() {
    let data = format!(
        "{HOST}#30=IFCCARTESIANPOINTLIST2D(((8.,0.),(8.,8.),(0.,8.),(0.,0.)));\n#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((0.,0.));\n#33=IFCCARTESIANPOINT((1.,0.));\n#34=IFCCARTESIANPOINT((2.,0.));\n\
#35=IFCCARTESIANPOINT((3.,-1000.));\n#36=IFCCARTESIANPOINT((4.,-1000.));\n#37=IFCCARTESIANPOINT((5.,0.));\n\
#38=IFCCARTESIANPOINT((6.,0.));\n#39=IFCCARTESIANPOINT((8.,0.));\n\
#40=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#32,#33,#34,#35,#36,#37,#38,#39),.UNSPECIFIED.,.F.,.F.,\
(3,1,1,1,1,1,3),(0.,0.51,0.52,0.53,0.54,0.55,1.),.UNSPECIFIED.,(1.,1.,1.,1.E308,1.E308,1.,1.,1.));\n\
#41=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#42=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#40);\n\
#43=IFCCOMPOSITECURVE((#41,#42),.F.);\n#44=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#43);\n\
#45=IFCEXTRUDEDAREASOLID(#44,#4,#2,1.);\n"
    );
    let below = 500.0 * (1.0 + (5.0 + 0.01 / 0.46) - (1.0 + 0.51 / 0.52));
    mesh_item(&data, 45).assert_volume(64.0 + below, 0.05, "a rectangle and what hangs below it");
}

/// A profile `points - 1` wide and 2 high whose lower side is a B-spline over
/// control points one apart, each at the `height` of its index, extruded 1.
fn lower_side_profile(degree: usize, points: usize, quality: TessellationQuality, height: impl Fn(usize) -> f64) -> Meshed {
    let width = points - 1;
    let end = height(width);
    let mut data = format!(
        "{HOST}#30=IFCCARTESIANPOINTLIST2D((({width}.,{end:.6}),({width}.,2.),(0.,2.),(0.,0.)));\n#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n"
    );
    for i in 0..points {
        data += &format!("#{}=IFCCARTESIANPOINT(({i}.,{:.6}));\n", 1000 + i, height(i));
    }
    let list = |item: &dyn Fn(usize) -> String, count: usize| (0..count).map(item).collect::<Vec<_>>().join(",");
    let spans = points - degree;
    let refs = list(&|i| format!("#{}", 1000 + i), points);
    let counts = list(&|i| if i == 0 || i == spans { degree + 1 } else { 1 }.to_string(), spans + 1);
    let knots = list(&|i| format!("{i}."), spans + 1);
    data += &format!(
        "#36=IFCBSPLINECURVEWITHKNOTS({degree},({refs}),.UNSPECIFIED.,.F.,.F.,({counts}),({knots}),.UNSPECIFIED.);\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
    );
    mesh_item_at(&data, 41, quality)
}

/// [`lower_side_profile`] at height 0 and 1 in turn.
fn wave_profile(degree: usize, points: usize, quality: TessellationQuality) -> Meshed {
    lower_side_profile(degree, points, quality, |i| (i % 2) as f64)
}

/// An edge's sampler joins at most 128 segments at Medium and 64 at Low. With
/// more corners it left a uniform grid standing: with 257 points every sample
/// sat at height 0, so the profile's area came out as 512 instead of 384.
#[test]
fn issue_14115_a_bspline_with_more_corners_than_edge_segments_keeps_its_area() {
    use TessellationQuality::{Low, Medium};
    // Each zigzag step takes a triangle of area 1/2 off the 2 high rectangle.
    for (points, quality) in [(100, Medium), (128, Medium), (129, Medium), (130, Medium), (257, Medium), (65, Low), (66, Low), (257, Low)] {
        let what = format!("{points} points at {quality:?}");
        wave_profile(1, points, quality).assert_volume(1.5 * (points - 1) as f64, 0.01, &what);
    }
}

/// Smooth curves with more bends than those segments can follow. The bends
/// were found, did not fit and were dropped, or the segments ran out before
/// them: the first curve read as 9.38. Each bump is one control point at
/// height 1 among others at 0, and has the area 1 under it, less what the
/// curve's end cuts off.
#[test]
fn issue_14115_a_smooth_bspline_with_more_bends_than_edge_segments_keeps_its_area() {
    use TessellationQuality::{Low, Medium};
    for (points, quality, every, under) in
        [(73, Low, 5, 14.75), (145, Medium, 9, 15.875), (145, Medium, 5, 28.875), (73, Low, 9, 7.875)]
    {
        let bumps = lower_side_profile(2, points, quality, |i| if i % every == 1 { 1.0 } else { 0.0 });
        let what = format!("{points} points at {quality:?}, every {every}th up");
        bumps.assert_volume(2.0 * (points - 1) as f64 - under, 0.005 * under, &what);
    }
}

/// #14782: a smooth wave past those segments, which read about 50 off at
/// Medium. The area under it is 17/24 in each end span, and 1/3 and 2/3 in turn
/// in the 253 between them, first and last 1/3: 127.75 in all.
#[test]
fn issue_14782_a_long_smooth_wave_keeps_its_area() {
    use TessellationQuality::{Low, Medium};
    for quality in [Medium, Low] {
        wave_profile(2, 257, quality).assert_volume(512.0 - 127.75, 0.1, &format!("{quality:?}"));
    }
}

/// A long gentle arch needs few points, however many knots it has.
#[test]
fn issue_14115_a_long_gentle_bspline_reads_with_few_points() {
    use TessellationQuality::{Low, Medium};
    // Along a parabola from 0 up to 1 and back, under which 2/3 of the width
    // lies: it leaves 4/3 of the width below the top at 2.
    for (points, quality) in [(145, Medium), (146, Medium), (400, Medium), (73, Low), (74, Low), (400, Low)] {
        let width = (points - 1) as f64;
        let arch = lower_side_profile(2, points, quality, |i| 4.0 * i as f64 * (width - i as f64) / (width * width));
        let what = format!("{points} points at {quality:?}");
        arch.assert_volume(width * 4.0 / 3.0, 0.005 * width, &what);
        // An edge's segments are enough: no points of its own per knot. Six
        // vertices each, two for the caps and four for the side.
        let vertices = arch.result.expect("asserted above").vertex_count();
        assert!(vertices <= 6 * (128 + 4), "{what}: {vertices} vertices");
    }
}

/// An extrusion by 1 of the B-spline over `points`, closed by the polyline
/// `back` from its end to its start. `knots`: the multiplicities and values.
fn closed_by_polyline(degree: usize, points: &[&str], knots: &str, weights: Option<&str>, back: &str) -> Meshed {
    closed_by_polyline_at(degree, points, knots, weights, back, TessellationQuality::Medium)
}

fn closed_by_polyline_at(
    degree: usize, points: &[&str], knots: &str, weights: Option<&str>, back: &str, quality: TessellationQuality,
) -> Meshed {
    let mut data = format!("{HOST}#30=IFCCARTESIANPOINTLIST2D(({back}));\n#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n");
    let mut refs = Vec::new();
    for (i, point) in points.iter().enumerate() {
        data += &format!("#{}=IFCCARTESIANPOINT({point});\n", 100 + i);
        refs.push(format!("#{}", 100 + i));
    }
    let (rational, weights) = weights.map_or(("", String::new()), |list| ("RATIONAL", format!(",{list}")));
    data += &format!(
        "#36=IFC{rational}BSPLINECURVEWITHKNOTS({degree},({}),.UNSPECIFIED.,.F.,.F.,{knots},.UNSPECIFIED.{weights});\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n",
        refs.join(",")
    );
    mesh_item_at(&data, 41, quality)
}

/// A wide flat arc keeps the chord tolerance, as a trimmed circle of a profile
/// does. At the angle step alone its chords were over 80 mm off, and the
/// outline crossed the corner (3, -0.88), 37 mm from the curve.
#[test]
fn issue_14115_a_wide_flat_bspline_does_not_cross_its_own_outline() {
    let back = "(36.,0.),(36.,1.),(3.,-0.88),(0.,1.),(0.,0.)";
    let wide = closed_by_polyline(2, &["(0.,0.)", "(18.,-6.)", "(36.,0.)"], "(3,3),(0.,1.)", None, back);
    // 72 below y = 0, and 0.18 + 1.98 between it and the way back.
    wide.assert_volume(74.16, 0.02, "wide flat arc");
}

/// A short knot span got no refinement of its own, and the chords at its
/// quarters were 15 mm off: the outline crossed the corner (0.875, -0.975).
#[test]
fn issue_14115_a_bend_in_a_short_knot_span_does_not_cross_the_outline() {
    use TessellationQuality::{Low, Lowest, Medium};
    // A parabola from (0, 0) through (1, -1) to (2, 0), with 4/3 over it, and
    // then the line y = 0. The way back encloses 4.05 with that line.
    let back = "(4.,0.),(4.,3.),(0.875,-0.975),(0.,3.),(0.,0.)";
    let points = ["(0.,0.)", "(1.,-2.)", "(2.,0.)", "(3.,0.)", "(4.,0.)"];
    for (quality, tol) in [(Medium, 0.002), (Low, 0.005), (Lowest, 0.02)] {
        let bent = closed_by_polyline_at(2, &points, "(3,2,3),(0.,0.001,1.)", None, back, quality);
        bent.assert_volume(4.0 / 3.0 + 4.05, tol, &format!("{quality:?}"));
    }
}

/// Weights at the end of the f64 range: at some parameters only their sum
/// overflows, and the division put the point at the origin, which is finite.
#[test]
fn issue_14115_a_bspline_whose_weight_sum_overflows_reads_as_written() {
    let huge = closed_by_polyline(
        2, &["(0.25,0.5)", "(0.5,0.5)", "(0.75,0.5)"], "(3,3),(0.,1.)",
        Some("(1.7976931348623157E308,1.7976931348623157E308,1.7976931348623147E308)"),
        "(0.75,0.5),(0.75,2.),(0.25,2.),(0.25,0.5)",
    );
    huge.assert_volume(0.75, 1e-6, "a rectangle whose lower side is the curve");
}

/// Close to its start the heavy last control point has a tiny basis value, for
/// which it was left out: a sample at 1/16 lay on y = 0, and the outline
/// crossed the notch in its way back.
#[test]
fn issue_14115_a_heavy_last_control_point_does_not_cross_the_outline() {
    let mut points: Vec<String> = (0..9).map(|i| format!("({:?},0.)", f64::from(i) / 9.0)).collect();
    points.push("(1.,1.)".into());
    let points: Vec<&str> = points.iter().map(String::as_str).collect();
    let heavy = closed_by_polyline(
        9, &points, "(10,10),(0.,1.)", Some("(1.,1.,1.,1.,1.,1.,1.,1.,1.,1.E10)"),
        "(1.,1.),(1.,-1.),(0.09,-1.),(0.09,0.005),(0.055,0.005),(0.055,-1.),(0.,-1.),(0.,0.)",
    );
    // By fine sampling of the exact curve.
    heavy.assert_volume(1.4297, 0.001, "the outline as written");
}

/// A profile curve whose weights in one knot span are so far apart that f64
/// cannot compute its shape is refused, not drawn as something else, and that is reported:
/// the item is an error, and a cutter is on record with its host whole.
#[test]
fn issue_14115_a_bspline_profile_with_weights_beyond_f64_is_refused_on_record() {
    let curve = "#30=IFCCARTESIANPOINT((0.,0.));\n#31=IFCCARTESIANPOINT((1.,1.));\n#32=IFCCARTESIANPOINT((2.,0.));\n\
#33=IFCCARTESIANPOINT((3.,1.));\n#34=IFCCARTESIANPOINT((4.,0.));\n\
#36=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#30,#31,#32,#33,#34),.UNSPECIFIED.,.F.,.F.,(3,2,3),(0.,1.,2.),.UNSPECIFIED.,\
(1.E-150,2.E-150,1.E-150,1.E300,1.E-150));\n#35=IFCPOLYLINE((#34,#30));\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#35);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n";
    assert!(mesh_item(&format!("{HOST}{curve}"), 41).result.is_err());
    let cut = mesh_item(&format!("{HOST}{curve}#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#41);\n"), 46);
    cut.assert_volume(16.0, 1e-6, "the host stays whole");
    assert_eq!(cut.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into())]);
}

/// Half a micrometre is little, but it is where the file says the next segment
/// begins.
#[test]
fn issue_14115_a_very_short_bspline_segment_is_read() {
    let short = closed_by_polyline(
        1, &["(0.,0.)", "(5.E-7,0.)"], "(2,2),(0.,1.)", None, "(5.E-7,0.),(2.,0.),(2.,2.),(0.,2.),(0.,0.)",
    );
    short.assert_volume(4.0, 1e-3, "a square with a short segment");
}

/// A curve on one point is no segment, also where rounding moves it.
#[test]
fn issue_14115_a_bspline_segment_on_one_point_is_refused() {
    // At the second place rounding makes several samples that differ.
    for x in [12000000.2, 12000000000.2] {
        let at = |dx: f64, y: f64| format!("({:?},{y:?})", x + dx);
        let back = [at(0.0, 0.0), at(2.0, 0.0), at(2.0, 2.0), at(0.0, 2.0), at(0.0, 0.0)].join(",");
        for weights in [None, Some("(3.,1.)")] {
            let point = closed_by_polyline(1, &[&at(0.0, 0.0), &at(0.0, 0.0)], "(2,2),(0.,1.)", weights, &back);
            assert!(point.result.is_err(), "{x} {weights:?}: {:?}", point.failures);
        }
    }
}

/// Between knots that are neighbours in f64 there is no parameter to sample.
#[test]
fn issue_14115_a_bend_between_neighbouring_floats_is_kept() {
    let back = "(2.,0.),(2.,-2.),(0.,-2.),(0.,0.)";
    // One and two steps wide.
    for ends in ["(3,3),(1.,1.0000000000000002)", "(3,3),(1.,1.0000000000000004)"] {
        // Under the parabola 2/3 of its width 2 by its height 1.
        let arch = closed_by_polyline(2, &["(0.,0.)", "(1.,2.)", "(2.,0.)"], ends, None, back);
        arch.assert_volume(4.0 + 4.0 / 3.0, 0.002, ends);
        let line = closed_by_polyline(2, &["(0.,0.)", "(1.,0.)", "(2.,0.)"], ends, None, back);
        line.assert_volume(4.0, 1e-6, ends);
    }
    // A closed curve over such a span: no sample leaves its start. The area
    // is 15, less 0.06 where round outlines are simplified by up to 10 mm.
    let data = format!(
        "{HOST}#30=IFCCARTESIANPOINT((0.,0.));\n#31=IFCCARTESIANPOINT((10.,0.));\n#32=IFCCARTESIANPOINT((0.,10.));\n\
#36=IFCBSPLINECURVEWITHKNOTS(3,(#30,#31,#32,#30),.UNSPECIFIED.,.T.,.F.,(4,4),(1.,1.0000000000000002),.UNSPECIFIED.);\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n#39=IFCCOMPOSITECURVE((#37),.F.);\n\
#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
    );
    mesh_item(&data, 41).assert_volume(15.0, 0.1, "a loop");
    // A corner whose double knot was rounded into two: two parabolas, each
    // 2/3 below y = 0, under a rectangle 4 wide and 2 high.
    let split = closed_by_polyline(
        2, &["(0.,0.)", "(1.,-1.)", "(2.,0.)", "(3.,-1.)", "(4.,0.)"],
        "(3,1,1,3),(0.,0.5,0.5000000000000001,1.)", None, "(4.,0.),(4.,2.),(0.,2.),(0.,0.)",
    );
    split.assert_volume(8.0 + 4.0 / 3.0, 0.01, "a rounded double knot");
}

#[test]
fn issue_14115_a_reversed_bspline_segment_reads_against_its_curve() {
    // The arc authored from (2, 1) back to (1, 2), used with SameSense .F..
    let data = format!(
        "{HOST}{CUTTER}#60=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#34,#33,#32),.CIRCULAR_ARC.,.F.,.F.,(3,3),(0.,1.),\
.PIECEWISE_BEZIER_KNOTS.,(1.,0.707106781186548,1.));\n\
#61=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#60);\n\
#62=IFCCOMPOSITECURVE((#38,#61,#40),.F.);\n\
#63=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#62);\n\
#64=IFCEXTRUDEDAREASOLID(#63,#4,#2,1.);\n"
    );
    mesh_item(&data, 64).assert_volume(CUTTER_AREA, ARC_TOL, "reversed B-spline segment");
}

#[test]
fn issue_14115_a_bspline_segment_reads_in_an_inner_loop() {
    // A 6 x 6 plate, x and y in [-1, 5], with the rounded square as its hole.
    let data = format!(
        "{HOST}{CUTTER}#60=IFCCARTESIANPOINTLIST2D(((-1.,-1.),(5.,-1.),(5.,5.),(-1.,5.),(-1.,-1.)));\n\
#61=IFCINDEXEDPOLYCURVE(#60,$,.F.);\n\
#63=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#61,(#41));\n\
#64=IFCEXTRUDEDAREASOLID(#63,#4,#2,1.);\n"
    );
    mesh_item(&data, 64).assert_volume(36.0 - CUTTER_AREA, ARC_TOL, "plate with a rounded hole");
}

#[test]
fn issue_14115_a_dropped_cutter_referenced_twice_drops_twice_and_is_not_a_cycle() {
    // Dropping a cutter unwinds its subtree's frames, including the exits
    // that take its nodes back off the path; left on it, the second
    // reference to the same cutter would read as a cycle and fail the item.
    let data = format!(
        "{HOST}{CUTTER}{BROKEN_CUTTER}#57=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#56);\n#58=IFCCSGSOLID(#57);\n\
#46=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#58);\n#47=IFCBOOLEANRESULT(.DIFFERENCE.,#46,#58);\n"
    );
    let meshed = mesh_item(&data, 47);
    meshed.assert_volume(16.0, 1e-6, "host kept through both references");
    // One record per dropped reference, and no cycle or EmptyOperand record.
    assert_eq!(meshed.failures, vec![BoolFailureReason::UnsupportedOperand("IfcExtrudedAreaSolid".into()); 2]);
}
