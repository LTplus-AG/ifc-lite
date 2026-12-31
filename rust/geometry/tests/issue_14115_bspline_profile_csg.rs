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
use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_4, PI};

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
        let ledger = EdgeLedger::build(mesh, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle);
        assert!(
            !ledger.is_empty() && ledger.strictly_paired(),
            "mesh must be closed before checking volume: {} unbalanced edge(s); failures {:?}",
            ledger.unbalanced().count(),
            self.failures
        );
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
    // unsupported surface added by its inner UNION step (a DIFFERENCE hole
    // already drops the cutter at #79 under #14734 before #56 is read).
    // One cutter, one record.
    let data = format!(
        "{HOST}{CUTTER}{BROKEN_CUTTER}#78=IFCSURFACEOFLINEAREXTRUSION(#42,#44,#2,1.);\n\
#79=IFCBOOLEANRESULT(.UNION.,#45,#78);\n#57=IFCBOOLEANRESULT(.DIFFERENCE.,#79,#56);\n\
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

/// Extreme rational weights rescale per sample instead of overflowing to NaN
/// (#14225), so the profile follows the rational cubic rather than dropping
/// interior points or refusing a valid curve.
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
    solid(1000.0, "(1.,1.,1.,1.)").assert_volume(3.2e6, 3.2e4, "ordinary weights");
    // The two inner control points outweigh the ends so the curve follows its
    // lower control polygon (2 size^2 above and ~2 size^2 below, vs 2 size^2
    // alone if interior samples were dropped).
    for size in [10.0, 1000.0] {
        solid(size, "(1.,1.E308,1.E308,1.)")
            .assert_volume(4.0 * size * size, 0.05 * size * size, "heavy inner points");
    }
    // One end outweighs the rest, so the curve runs along the line y = 0.
    for weights in ["(1.E308,1.,1.,1.)", "(1.,1.,1.,1.E308)"] {
        solid(1000.0, weights).assert_volume(2.0e6, 10.0, weights);
    }
}

/// Non-finite profile B-spline inputs (an overflowing knot range or a
/// non-finite control point) are still refused rather than flattened to a chord.
#[test]
fn issue_14115_a_bspline_with_a_non_finite_point_refuses_the_profile() {
    for (what, p33, knots) in [
        ("overflowing knot range", "(-1000.,-1000.)", "(-1.E308,1.E308)"),
        ("non-finite control point", "(-1000.,-1.E309)", "(0.,1.)"),
    ] {
        let data = format!(
            "{HOST}#30=IFCCARTESIANPOINTLIST2D(((1000.,0.),(1000.,1000.),(-1000.,1000.),(-1000.,0.)));\n\
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((-1000.,0.));\n#33=IFCCARTESIANPOINT({p33});\n\
#34=IFCCARTESIANPOINT((1000.,-1000.));\n#35=IFCCARTESIANPOINT((1000.,0.));\n\
#36=IFCRATIONALBSPLINECURVEWITHKNOTS(3,(#32,#33,#34,#35),.UNSPECIFIED.,.F.,.F.,(4,4),{knots},.UNSPECIFIED.,(1.,1.,1.,1.));\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
        );
        let error = mesh_item(&data, 41).result.expect_err(what).to_string();
        assert!(error.contains("does not describe a profile segment"), "{what}: {error}");
    }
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

#[test]
fn issue_14115_profile_refuses_bspline_that_exceeds_corner_cap() {
    // Degree-1 sawtooth with 257 control points (i, i % 2) and 255 interior
    // corners (> 128 Medium cap). Falling back to the uniform grid would drop
    // authored corners and enclose a larger area; the profile path refuses it.
    let mut data = String::from(HOST);
    let mut pt_refs = Vec::with_capacity(257);
    for i in 0..=256 {
        let id = 100 + i;
        let y = (i % 2) as f64;
        data.push_str(&format!("#{id}=IFCCARTESIANPOINT(({i}.,{y}.,0.));\n"));
        pt_refs.push(format!("#{id}"));
    }
    let mults: Vec<&str> = (0..=256).map(|i| if i == 0 || i == 256 { "2" } else { "1" }).collect();
    let knots: Vec<String> = (0..=256).map(|i| format!("{i}.")).collect();
    data.push_str(&format!(
        "#400=IFCBSPLINECURVEWITHKNOTS(1,({}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);\n\
#401=IFCCARTESIANPOINTLIST2D(((256.,0.),(256.,2.),(0.,2.),(0.,0.)));\n\
#402=IFCINDEXEDPOLYCURVE(#401,$,.F.);\n\
#403=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#400);\n\
#404=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#402);\n\
#405=IFCCOMPOSITECURVE((#403,#404),.F.);\n\
#406=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#405);\n\
#407=IFCEXTRUDEDAREASOLID(#406,#4,#2,1.);\n",
        pt_refs.join(","),
        mults.join(","),
        knots.join(",")
    ));
    let meshed = mesh_item(&data, 407);
    assert!(
        meshed.result.is_err(),
        "profile B-spline that dropped corners at the cap must be refused, not meshed"
    );
}

fn lower_side_profile(
    degree: usize,
    points: usize,
    quality: TessellationQuality,
    height: impl Fn(usize) -> f64,
) -> Meshed {
    let width = points - 1;
    let end = height(width);
    let mut data = format!(
        "{HOST}#30=IFCCARTESIANPOINTLIST2D((({width}.,{end:.6}),({width}.,2.),(0.,2.),(0.,0.)));\n#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n"
    );
    for i in 0..points {
        data += &format!(
            "#{}=IFCCARTESIANPOINT(({i}.,{:.6}));\n",
            1000 + i,
            height(i)
        );
    }
    let list = |item: &dyn Fn(usize) -> String, count: usize| {
        (0..count).map(item).collect::<Vec<_>>().join(",")
    };
    let spans = points - degree;
    let refs = list(&|i| format!("#{}", 1000 + i), points);
    let counts = list(
        &|i| if i == 0 || i == spans { degree + 1 } else { 1 }.to_string(),
        spans + 1,
    );
    let knots = list(&|i| format!("{i}."), spans + 1);
    data += &format!(
        "#36=IFCBSPLINECURVEWITHKNOTS({degree},({refs}),.UNSPECIFIED.,.F.,.F.,({counts}),({knots}),.UNSPECIFIED.);\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
    );
    mesh_item_at(&data, 41, quality)
}

/// #14782: a smooth wave past those segments, which read about 50 off at
/// Medium. The area under it is 17/24 in each end span, and 1/3 and 2/3 in turn
/// in the 253 between them, first and last 1/3: 127.75 in all.
#[test]
fn issue_14782_a_long_smooth_wave_keeps_its_area() {
    use TessellationQuality::{Low, Medium};
    for quality in [Medium, Low] {
        lower_side_profile(2, 257, quality, |i| (i % 2) as f64).assert_volume(512.0 - 127.75, 0.1, &format!("{quality:?}"));
    }
}

/// A long gentle arch needs few points, however many knots it has.
#[test]
fn issue_14115_a_long_gentle_bspline_reads_with_few_points() {
    use TessellationQuality::{Low, Medium};
    // Along a parabola from 0 up to 1 and back, under which 2/3 of the width
    // lies: it leaves 4/3 of the width below the top at 2.
    for (points, quality) in [
        (145, Medium),
        (146, Medium),
        (400, Medium),
        (73, Low),
        (74, Low),
        (400, Low),
    ] {
        let width = (points - 1) as f64;
        let arch = lower_side_profile(2, points, quality, |i| {
            4.0 * i as f64 * (width - i as f64) / (width * width)
        });
        let what = format!("{points} points at {quality:?}");
        arch.assert_volume(width * 4.0 / 3.0, 0.005 * width, &what);
        // An edge's segments are enough: no points of its own per knot. Six
        // vertices each, two for the caps and four for the side.
        let vertices = arch.result.expect("asserted above").vertex_count();
        assert!(vertices <= 6 * (128 + 4), "{what}: {vertices} vertices");
    }
}

/// #14262 / review `PRRT_kwDOQ3UF-87J4lHg`: a degree-1 B-spline profile segment
/// with two interior knots 1e-12 apart keeps both polygon corners `(1, 0)` and
/// `(1, 1)` (area 3.0, not 3.5 from dropping `(1, 0)`), across knot scales.
#[test]
fn issue_14115_close_degree_one_knots_keep_both_profile_corners() {
    for scale in [1e-12, 1.0, 100.0] {
        let k1 = 0.31 * scale;
        let k2 = (0.31 + 1e-12) * scale;
        let data = format!(
            "{HOST}\
#30=IFCCARTESIANPOINTLIST2D(((2.,1.),(2.,-1.),(0.,-1.),(0.,0.)));\n\
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#32=IFCCARTESIANPOINT((0.,0.));\n#33=IFCCARTESIANPOINT((1.,0.));\n\
#34=IFCCARTESIANPOINT((1.,1.));\n#35=IFCCARTESIANPOINT((2.,1.));\n\
#36=IFCBSPLINECURVEWITHKNOTS(1,(#32,#33,#34,#35),.UNSPECIFIED.,.F.,.F.,(2,1,1,2),(0.,{k1:.17E},{k2:.17E},{scale:.17E}),.UNSPECIFIED.);\n\
#37=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n#38=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36);\n\
#39=IFCCOMPOSITECURVE((#37,#38),.F.);\n#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#39);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.);\n"
        );
        mesh_item_at(&data, 41, TessellationQuality::Medium)
            .assert_volume(3.0, 0.01, &format!("scale {scale:e}"));
    }
}

fn short_span_lower_side(
    degree: usize,
    ys: &[f64],
    mults: &str,
    knots: &str,
    top: f64,
) -> Meshed {
    let pts = ys
        .iter()
        .enumerate()
        .map(|(i, &y)| {
            let id = 100 + i;
            let x = i as f64 / degree as f64;
            format!("#{id}=IFCCARTESIANPOINT(({x:.17},{y:.17}));")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let refs = (0..ys.len())
        .map(|i| format!("#{}", 100 + i))
        .collect::<Vec<_>>()
        .join(",");
    let data = format!(
        "{HOST}{pts}\n\
#30=IFCCARTESIANPOINTLIST2D(((3.,0.),(3.,{top:.1}),(0.,{top:.1}),(0.,0.)));\n\
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);\n\
#50=IFCBSPLINECURVEWITHKNOTS({degree},({refs}),.UNSPECIFIED.,.F.,.F.,({mults}),({knots}),.UNSPECIFIED.);\n\
#51=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#31);\n\
#52=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#50);\n\
#53=IFCCOMPOSITECURVE((#51,#52),.F.);\n\
#54=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#53);\n\
#55=IFCEXTRUDEDAREASOLID(#54,#4,#2,1.);\n"
    );
    mesh_item(&data, 55)
}

fn closed_quadratic_lowest(coords: &[(f64, f64)], mults: &str, knots: &str) -> Meshed {
    let pts = coords
        .iter()
        .enumerate()
        .map(|(i, &(x, y))| format!("#{}=IFCCARTESIANPOINT(({x:.17},{y:.17}));", 100 + i))
        .collect::<Vec<_>>()
        .join("\n");
    let refs = (0..coords.len())
        .map(|i| format!("#{}", 100 + i))
        .collect::<Vec<_>>()
        .join(",");
    let data = format!(
        "{HOST}{pts}\n\
#50=IFCBSPLINECURVEWITHKNOTS(2,({refs}),.UNSPECIFIED.,.T.,.F.,({mults}),({knots}),.UNSPECIFIED.);\n\
#54=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#50);\n\
#55=IFCEXTRUDEDAREASOLID(#54,#4,#2,1.);\n"
    );
    mesh_item_at(&data, 55, TessellationQuality::Lowest)
}

/// A non-degraded quartic profile with a 1/512-wide interior Bézier span
/// (`y = 16u(1-u)(1-2u)^2`, zero at both ends and midpoint, signed area 8/15)
/// must follow its Bézier chord bound instead of vanishing at fixed probes.
#[test]
fn issue_14115_short_span_quartic_profile_keeps_its_area() {
    let ys = [0.0, 0.0, 0.0, 0.0, 0.0, 4.0, -16.0 / 3.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    let k1 = 105.0 / 256.0;
    let k2 = 211.0 / 512.0;
    let knots = format!("0.,{k1:.17},{k2:.17},1.");
    short_span_lower_side(4, &ys, "5,4,4,5", &knots, 2.0)
        .assert_volume(6.0 - 8.0 / 15.0, 0.01, "quartic short-span bump");
}

/// A non-degraded cubic profile with an 11/512-wide interior Bézier span
/// (`y = 3u(1-u)(7-11u)`, zero at the 280/512 refinement probe `u = 7/11`,
/// signed area 3/4) must follow its Bézier chord bound too.
#[test]
fn issue_14115_short_span_cubic_profile_keeps_its_area() {
    let ys = [0.0, 0.0, 0.0, 0.0, 7.0, -4.0, 0.0, 0.0, 0.0, 0.0];
    let k1 = 273.0 / 512.0;
    let k2 = 284.0 / 512.0;
    let knots = format!("0.,{k1:.17},{k2:.17},1.");
    short_span_lower_side(3, &ys, "4,3,3,4", &knots, 4.0)
        .assert_volume(12.0 - 0.75, 0.01, "cubic short-span wave");
}

/// Small closed rational circles (`r = 6 mm` and `r = 3 mm`, below `Lowest`'s
/// 8 mm chord tolerance) must not collapse to a zero-area 2-point ring or refuse.
#[test]
fn issue_14115_small_closed_bspline_circle_keeps_its_area_at_lowest() {
    let w = FRAC_1_SQRT_2;
    for r in [0.006_f64, 0.003_f64] {
        let coords = [
            (r, 0.0), (r, r), (0.0, r), (-r, r), (-r, 0.0),
            (-r, -r), (0.0, -r), (r, -r), (r, 0.0),
        ];
        let pts = coords
            .iter()
            .enumerate()
            .map(|(i, &(x, y))| format!("#{}=IFCCARTESIANPOINT(({x:.17},{y:.17}));", 100 + i))
            .collect::<Vec<_>>()
            .join("\n");
        let data = format!(
            "{HOST}{pts}\n\
#50=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(#100,#101,#102,#103,#104,#105,#106,#107,#108),.CIRCULAR_ARC.,.T.,.F.,\
(3,2,2,2,3),(0.,0.25,0.5,0.75,1.),.UNSPECIFIED.,(1.,{w:.17},1.,{w:.17},1.,{w:.17},1.,{w:.17},1.));\n\
#54=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#50);\n\
#55=IFCEXTRUDEDAREASOLID(#54,#4,#2,1.);\n"
        );
        let expected = PI * r * r;
        mesh_item_at(&data, 55, TessellationQuality::Lowest).assert_volume(
            expected,
            0.15 * expected,
            &format!("closed circle r={r} at Lowest"),
        );
    }
}

/// A shallow 4 mm parabolic arch over a 60 mm chord (exact area 80 mm²) must
/// keep its area at `Lowest` both directly and after knot insertion at
/// `u = 0.2, 0.6, 0.8`.
#[test]
fn issue_14115_shallow_closed_parabolic_arch_keeps_its_area_at_lowest() {
    let expected = 0.060 * 0.004 / 3.0;
    let orig = [
        (0.0, 0.0), (0.015, 0.0), (0.030, 0.0), (0.045, 0.0),
        (0.060, 0.0), (0.030, 0.004), (0.0, 0.0),
    ];
    closed_quadratic_lowest(&orig, "3,2,2,3", "0.,0.125,0.25,1.").assert_volume(
        expected,
        0.15 * expected,
        "shallow closed parabolic arch at Lowest",
    );
    let split = [
        (0.0, 0.0), (0.015, 0.0), (0.030, 0.0), (0.045, 0.0), (0.060, 0.0),
        (0.054, 0.0008), (0.048, 0.00128), (0.036, 0.00224), (0.024, 0.00192),
        (0.018, 0.00176), (0.012, 0.00128), (0.006, 0.0008), (0.0, 0.0),
    ];
    closed_quadratic_lowest(&split, "3,2,2,2,2,2,3", "0.,0.125,0.25,0.4,0.7,0.85,1.").assert_volume(
        expected,
        0.15 * expected,
        "knot-inserted parabolic arch at Lowest",
    );
}

/// Simple CCW closed quadratic loops whose coarse chords self-cross must
/// resolve their true area at `Lowest`: both zero-net-area cancelling loops
/// (`160 mm²`, at `1 mm` and `0.7 µm` corner offsets) and a branched loop with
/// nonzero coarse net area (`194.5 mm²`, coarse ring `34.5 mm²` with crossings).
#[test]
fn issue_14115_cancelling_chord_closed_loop_keeps_its_area_at_lowest() {
    let expected = 1.6e-4;
    for (label, dy) in [("1mm offset", 0.001_f64), ("near-floor offset", 7e-7_f64)] {
        let coords = [
            (0.0, 0.0), (-0.015, 0.5 * dy), (-0.030, dy), (0.0, -0.004),
            (0.030, 0.0), (0.045, 0.5 * dy), (0.060, dy), (0.030, 0.004), (0.0, 0.0),
        ];
        closed_quadratic_lowest(&coords, "3,2,2,2,3", "0.,0.25,0.5,0.75,1.").assert_volume(
            expected,
            0.15 * expected,
            label,
        );
    }
    let branched = [
        (0.0, 0.0), (-0.0005, 0.035), (-0.001, 0.070), (-0.001, 0.035), (-0.001, 0.0),
        (-0.0155, 0.0005), (-0.030, 0.001), (0.0, -0.004), (0.030, 0.0),
        (0.045, 0.0005), (0.060, 0.001), (0.030, 0.004), (0.0, 0.0),
    ];
    closed_quadratic_lowest(&branched, "3,2,2,2,2,2,3", "0.,0.125,0.25,0.375,0.5,0.75,1.")
        .assert_volume(1.945e-4, 0.15 * 1.945e-4, "branched crossing loop at Lowest");
}
