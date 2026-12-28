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
use ifc_lite_geometry::mesh_check::closed_or_hairline;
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
        // An open mesh has no enclosed volume, only a number that may match one.
        assert!(closed_or_hairline(mesh), "the mesh has an open boundary; failures {:?}", self.failures);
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
    assert_eq!(vertices(TessellationQuality::Highest), vertices(TessellationQuality::Medium));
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

/// Weights whose sums overflow give points that are not finite. The sampler
/// skips a NaN, so the first case kept only its two ends and read as the
/// straight line between them.
#[test]
fn issue_14115_a_bspline_with_a_non_finite_point_refuses_the_profile() {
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
    for (what, size, weights) in [
        ("every interior sample NaN", 1000.0, "(1.,1.E308,1.E308,1.)"),
        ("some interior samples infinite", 10.0, "(1.,1.E308,1.E308,1.)"),
        ("the start infinite", 1000.0, "(1.E308,1.,1.,1.)"),
        ("the end infinite", 1000.0, "(1.,1.,1.,1.E308)"),
    ] {
        let error = solid(size, weights).result.expect_err(what).to_string();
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

/// `#90`: a profile extruded by 1 whose first segment is the polyline through
/// `outline` written as a degree 1 B-spline, closed over the points `back`.
fn polyline_as_bspline(outline: &[[f64; 2]], back: &[[f64; 2]]) -> String {
    use std::fmt::Write;
    let mut data = HOST.to_string();
    for (i, [x, y]) in outline.iter().enumerate() {
        writeln!(data, "#{}=IFCCARTESIANPOINT(({x:.12},{y:.12}));", 100 + i).expect("a string takes any text");
    }
    let list = |items: Vec<String>| items.join(",");
    let last = outline.len() - 1;
    let refs = list((0..=last).map(|i| format!("#{}", 100 + i)).collect());
    let counts = list((0..=last).map(|i| if i == 0 || i == last { "2" } else { "1" }.to_string()).collect());
    let knots = list((0..=last).map(|i| format!("{i}.")).collect());
    let closing = [&outline[last..], back, &outline[..1]].concat();
    let closing = list(closing.iter().map(|[x, y]| format!("({x:.12},{y:.12})")).collect());
    write!(
        data,
        "#80=IFCBSPLINECURVEWITHKNOTS(1,({refs}),.UNSPECIFIED.,.F.,.F.,({counts}),({knots}),.UNSPECIFIED.);\n\
#81=IFCCARTESIANPOINTLIST2D(({closing}));\n#82=IFCINDEXEDPOLYCURVE(#81,$,.F.);\n\
#83=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#80);\n#84=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#82);\n\
#85=IFCCOMPOSITECURVE((#83,#84),.F.);\n#86=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#85);\n\
#90=IFCEXTRUDEDAREASOLID(#86,#4,#2,1.);\n"
    )
    .expect("a string takes any text");
    data
}

/// `teeth` legs from (0, 0) along y = 0 to (`teeth`, 0), each rising or falling
/// by `height` over one unit, closed over y = 2: area `(2 - height / 2) * teeth`,
/// or 2 * `teeth` when every tooth is cut off.
fn zigzag(teeth: u32, height: f64) -> String {
    let outline: Vec<[f64; 2]> = (0..=teeth).map(|i| [f64::from(i), height * f64::from(i % 2)]).collect();
    polyline_as_bspline(&outline, &[[f64::from(teeth), 2.0], [0.0, 2.0]])
}

#[test]
fn issue_14115_a_bspline_that_would_lose_its_corners_is_refused() {
    // 255 corners, more than one curve's 128 segments can keep. The sampler's
    // plain grid stands on every 16th point, which cuts off every tooth. The
    // lower teeth are within the turn a chord that long may take.
    for (height, quality) in [
        (1.0, TessellationQuality::Medium),
        (0.5, TessellationQuality::Medium),
        (1.0, TessellationQuality::Lowest),
    ] {
        let what = format!("teeth {height} high at {quality:?}");
        let result = mesh_item_at(&zigzag(256, height), 90, quality).result;
        let error = result.map(|_| ()).expect_err(&what).to_string();
        assert!(error.contains("does not describe a profile segment"), "{what}: {error}");
    }
}

#[test]
fn issue_14115_no_tooth_is_lost_near_the_corner_cap() {
    // A tooth close to a long chord of the plain grid passed the sampler's
    // chord test, so it was left out without the cap being reached.
    let result = mesh_item(&zigzag(129, 1.0), 90).result;
    let error = result.map(|_| ()).expect_err("128 corners leave no segment for the last leg").to_string();
    assert!(error.contains("does not describe a profile segment"), "{error}");
    for (teeth, quality) in [(127, TessellationQuality::Medium), (63, TessellationQuality::Low)] {
        // An odd zigzag ends on a tooth, so its closing polyline starts there.
        let what = format!("{teeth} legs at {quality:?}");
        mesh_item_at(&zigzag(teeth, 1.0), 90, quality).assert_volume(1.5 * f64::from(teeth), 1e-6, &what);
    }
}

#[test]
fn issue_14115_a_corner_on_a_grid_sample_is_not_lost_to_its_neighbour() {
    // Legs of uneven length, one per knot, so the sampler's plain grid stands on
    // every fourth or second corner. A neighbour took the place of such a corner
    // and the long chord left over passed the chord test: areas 383 and 78.975.
    // Each period is the (along, up) steps of its legs, repeated 16 times.
    let steps: [&[[f64; 2]]; 2] = [&[[10.0, 0.0], [0.0, 0.2], [10.0, 0.0], [0.0, -0.2]], &[[4.0, 0.1], [0.5, -0.1]]];
    for (period, area) in steps.into_iter().zip([352.0, 75.6]) {
        let mut outline = vec![[0.0, 0.0]];
        let (mut x, mut y) = (0.0, 0.0);
        for [along, up] in period.iter().cycle().take(16 * period.len()) {
            (x, y) = (x + along, y + up);
            outline.push([x, y]);
        }
        let what = format!("{} uneven legs", 16 * period.len());
        mesh_item(&polyline_as_bspline(&outline, &[[x, -1.0], [0.0, -1.0]]), 90).assert_volume(area, 1e-3, &what);
    }
}

#[test]
fn issue_14115_a_coarse_quality_does_not_cost_a_bspline_its_corners() {
    // 39 corners are past the cap at `Lowest` and well within it at `Medium`.
    for quality in [TessellationQuality::Medium, TessellationQuality::Lowest] {
        mesh_item_at(&zigzag(40, 1.0), 90, quality).assert_volume(60.0, 1e-6, &format!("zigzag at {quality:?}"));
    }
}

#[test]
fn issue_14115_a_round_bspline_of_many_short_legs_still_reads() {
    // Half a disc of radius 2 as 200 legs: more corners than the cap, but each
    // so slight that the plain grid follows them within the chord test.
    let outline: Vec<[f64; 2]> = (0..=200)
        .map(|i| f64::from(i) * std::f64::consts::PI / 200.0)
        .map(|angle| [2.0 * angle.cos(), 2.0 * angle.sin()])
        .collect();
    mesh_item(&polyline_as_bspline(&outline, &[]), 90).assert_volume(2.0 * std::f64::consts::PI, 0.05, "half disc");
}

/// [`zigzag`] with teeth 1 high as a degree 2 B-spline: every leg has its middle
/// as a control point, and every corner is two knots, `gap` apart, before
/// `scale` multiplies them all.
fn split_knot_zigzag(teeth: u32, gap: f64, scale: f64) -> String {
    let control: Vec<[f64; 2]> = (0..=2 * teeth)
        .map(|i| [f64::from(i) / 2.0, if i % 2 == 1 { 0.5 } else { f64::from(i / 2 % 2) }])
        .collect();
    let mut knots = vec![0.0];
    knots.extend((1..teeth).flat_map(|i| [f64::from(i), f64::from(i) + gap]));
    knots.push(f64::from(teeth));
    let last = knots.len() - 1;
    let counts: Vec<&str> = (0..=last).map(|i| if i == 0 || i == last { "3" } else { "1" }).collect();
    let knots: Vec<String> = knots.iter().map(|knot| format!("{:E}", knot * scale)).collect();
    let data = polyline_as_bspline(&control, &[[f64::from(teeth), 2.0], [0.0, 2.0]]);
    data.lines()
        .map(|line| match line.split_once("(1,(").filter(|_| line.starts_with("#80=")) {
            Some((head, tail)) => {
                let refs = tail.split_once(')').expect("the control points end").0;
                format!("{head}(2,({refs}),.UNSPECIFIED.,.F.,.F.,({}),({}),.UNSPECIFIED.);\n", counts.join(","), knots.join(","))
            }
            None => format!("{line}\n"),
        })
        .collect()
}

/// #14732: which corners count as lost depended on the scale of the knots and
/// on the rounding between them. A corner split a little wider was none, and
/// cutting off every tooth, a third more area, went unnoticed.
#[test]
fn issue_14732_a_profile_is_judged_alike_at_any_knot_scale() {
    for gap in [2e-11, 2e-10] {
        for scale in [1.0 / 256.0, 1.0, 100.0] {
            let what = format!("knots {gap:e} apart times {scale}");
            mesh_item(&split_knot_zigzag(40, gap, scale), 90).assert_volume(60.0, 1e-6, &what);
            let error = mesh_item(&split_knot_zigzag(256, gap, scale), 90).result.map(|_| ()).expect_err(&what).to_string();
            assert!(error.contains("does not describe a profile segment"), "{what}: {error}");
        }
    }
}
