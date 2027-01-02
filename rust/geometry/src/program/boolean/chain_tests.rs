// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A chain with a cut refused at the work limit is cut again; any other stays as it was.

use super::*;
use crate::kernel::budget::{element_count, enter_element, recut_chain, second_try, TestProfile};
use crate::kernel::mesh_bridge::subtract_on_fine_grid;
use crate::mesh_check::signed_volume;
use crate::GeometryProcessor;
use ifc_lite_core::{EntityDecoder, IfcSchema};
use std::collections::BTreeSet;
use std::fmt::Write;

/// The recess of the plate itself, 4000 x 3000 x 20 at 600, and those of its neighbours.
const OWN: [f64; 3] = [900.0, 600.0, 620.0];
const BELOW: [f64; 3] = [890.0, 0.0, 600.0];
const ABOVE: [f64; 3] = [905.0, 620.0, 650.0];

/// The plate minus upright prisms with 48 sides, each `[radius, from, to]`.
fn plate(cutters: &[[f64; 3]]) -> String {
    let mut data = String::from(
        "#1=IFCCARTESIANPOINT((0.,0.,600.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCDIRECTION((0.,0.,1.));\n#100=IFCBLOCK(#2,4000.,3000.,20.);\n",
    );
    for (n, [radius, from, to]) in cutters.iter().enumerate() {
        let (id, points) = (1000 * (n + 1), (0..48).map(|i| {
            let (y, x) = (f64::from(i) / 48.0 * std::f64::consts::TAU).sin_cos();
            (2000.0 + radius * x, 1500.0 + radius * y)
        }));
        let mut line = String::new();
        for (i, (x, y)) in points.enumerate() {
            writeln!(data, "#{}=IFCCARTESIANPOINT(({x:?},{y:?}));", id + 10 + i).unwrap();
            write!(line, "#{},", id + 10 + i).unwrap();
        }
        writeln!(
            data,
            "#{a}=IFCPOLYLINE(({line}#{first}));\n#{b}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{a});\n\
             #{c}=IFCCARTESIANPOINT((0.,0.,{from:?}));\n#{d}=IFCAXIS2PLACEMENT3D(#{c},$,$);\n\
             #{e}=IFCEXTRUDEDAREASOLID(#{b},#{d},#3,{depth:?});\n#{next}=IFCBOOLEANRESULT(.DIFFERENCE.,#{before},#{e});",
            a = id + 1, b = id + 2, c = id + 3, d = id + 4, e = id + 5, first = id + 10,
            next = 100 + n + 1, before = 100 + n, depth = to - from,
        ).unwrap();
    }
    data
}

/// Item `id` of `data`, its records, and the exact work charged to its element.
fn mesh(data: &str, id: u32) -> (Mesh, Vec<BoolFailure>, u64) {
    let _element = enter_element();
    mesh_in_element(data, id)
}

fn mesh_in_element(data: &str, id: u32) -> (Mesh, Vec<BoolFailure>, u64) {
    mesh_by(&BooleanClippingProcessor::new(), data, id)
}

fn mesh_by(recorder: &BooleanClippingProcessor, data: &str, id: u32) -> (Mesh, Vec<BoolFailure>, u64) {
    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut decoder = EntityDecoder::new(&content);
    let item = decoder.decode_by_id(id).unwrap();
    let mesh = match Frame::dispatches(&item) {
        true => recorder.process(&item, &mut decoder, &IfcSchema::new(), Default::default()).unwrap(),
        false => recorder.leaf_operand(BoolOp::Unknown, &item, &mut decoder, Default::default()).unwrap().0,
    };
    (mesh, recorder.take_failures(), element_count())
}

/// A chain with these `cutters`, of which the first was refused.
fn refused_at_once(base: &Mesh, cutters: &[&Mesh]) -> Chain {
    Chain {
        base: base.clone(), cutters: cutters.iter().map(|&cutter| Some(cutter.clone())).collect(),
        records: Vec::new(), sound: Some(base.clone()), length_unit_scale: 1.0,
    }
}

fn refused(records: &[BoolFailure]) -> usize {
    records.iter().filter(|r| matches!(r.reason, BoolFailureReason::OperandTooLarge { .. })).count()
}

fn corners(mesh: &Mesh) -> BTreeSet<[u32; 3]> {
    mesh.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]].map(f32::to_bits)).collect()
}

/// `#303`: the plate minus [`BELOW`], then the step `#301` that `step` makes of `#101`,
/// then minus [`ABOVE`] and [`OWN`].
fn with_step(step: &str) -> String {
    plate(&[BELOW, ABOVE, OWN]) + step
        + "#302=IFCBOOLEANRESULT(.DIFFERENCE.,#301,#2005);\n#303=IFCBOOLEANRESULT(.DIFFERENCE.,#302,#3005);\n"
}

/// A block as item `#201`.
fn block(at: &str, size: &str) -> String {
    format!("#203=IFCCARTESIANPOINT(({at}));\n#202=IFCAXIS2PLACEMENT3D(#203,$,$);\n#201=IFCBLOCK(#202,{size});\n")
}

/// The fault: the neighbours' recesses use up the limit, the plate's own is refused.
#[test]
fn a_refused_recess_is_cut_once_the_touching_ones_are_left_out() {
    let (alone, _, _) = mesh(&plate(&[OWN]), 101);
    let chain = plate(&[BELOW, ABOVE, OWN]);
    let (_, records, work) = mesh(&chain, 103);
    assert_eq!(records, vec![]);

    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (cut, records, charged) = mesh(&chain, 103);
    assert_eq!(records, vec![], "the refused cut is made good and no longer on record");
    assert!(charged >= work - 1, "the first pass has to reach the limit, or this says nothing");
    assert!((signed_volume(&cut) - signed_volume(&alone)).abs() < 1.0);
    assert_eq!(corners(&cut), corners(&alone), "the same recess in the same place");
    assert!(strict_closed_mesh(&cut));
}

/// Within the limit nothing changes: each step is the kernel's cut, touching or not.
#[test]
fn a_chain_within_the_limit_is_cut_as_before() {
    let data = plate(&[BELOW, ABOVE, OWN]);
    let (chain, records, _) = mesh(&data, 103);
    let clipper = ClippingProcessor::new();
    let steps = [1005, 2005, 3005].into_iter().fold(mesh(&data, 100).0, |host, cutter| {
        clipper.subtract_operand(&host, &mesh(&data, cutter).0).into_mesh().unwrap()
    });
    assert_eq!((chain.positions, chain.indices), (steps.positions, steps.indices));
    assert_eq!(records, vec![]);
}

/// Where the second pass does not get through either, the first result and all its
/// records stay. Neither pass may leave anything of the other behind.
#[test]
fn a_chain_refused_twice_stays_as_it_was() {
    let profile = TestProfile::new();
    profile.set_element_cap(Some(1));
    let (left, records, _) = mesh(&plate(&[BELOW, OWN, ABOVE]), 103);
    assert_eq!(records.len(), 3);
    assert_eq!(refused(&records), 3);
    assert!((signed_volume(&left) - 4000.0 * 3000.0 * 20.0).abs() < 1.0, "the plate stays whole");
}

/// Without a cutter that only touches, a second pass would do the same work again.
#[test]
fn a_chain_without_a_touching_cutter_is_not_cut_again() {
    let chain = plate(&[[700.0, 600.0, 620.0], [800.0, 590.0, 630.0]]);
    let (_, _, work) = mesh(&chain, 102);
    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (_, records, _) = mesh(&chain, 102);
    assert!(refused(&records) > 0, "{records:?}");
}

/// A cutter that could not be read stays on record, and so does the refused cut.
#[test]
fn a_chain_with_a_lost_cutter_is_not_cut_again() {
    let chain = plate(&[BELOW, ABOVE, OWN]) + "#104=IFCBOOLEANRESULT(.DIFFERENCE.,#103,#1);\n";
    let (_, _, work) = mesh(&chain, 103);
    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (_, records, _) = mesh(&chain, 104);
    assert_eq!(refused(&records), 1, "{records:?}");
    assert!(records.iter().any(|r| matches!(r.reason, BoolFailureReason::UnsupportedOperand(_))), "{records:?}");
}

/// An open result never replaces the first one.
#[test]
fn a_second_pass_that_leaves_the_host_open_does_not_count() {
    let data = plate(&[OWN]);
    let (mut base, cutter) = (mesh(&data, 100).0, mesh(&data, 1005).0);
    let again = |base: &Mesh| refused_at_once(base, &[&cutter]).without_contacts(0);
    assert!(again(&base).is_some());
    base.indices.truncate(base.indices.len() - 3);
    base.plane_tags = None;
    assert!(again(&base).is_none());
}

/// A second cut after the chain, here the one on the finer grid, is made as it was before
/// chains were cut again. At this limit each of the two fits, but not both on one allowance.
#[test]
fn a_second_cut_after_the_chain_is_not_lost() {
    let data = plate(&[BELOW, ABOVE, OWN]);
    let (whole, cutter) = (mesh(&data, 100).0, mesh(&data, 3005).0);
    let (_, _, first) = mesh(&data, 103);
    let later = || subtract_on_fine_grid(&whole, &[&cutter]);
    let of_the_later_cut = {
        let _element = enter_element();
        second_try(0, || { later().expect("the later cut is a sure one"); Some(element_count()) }).unwrap()
    };
    let of_the_chain = {
        let _element = enter_element();
        let chain = refused_at_once(&whole, &[&cutter]);
        recut_chain(|| { chain.without_contacts(0).expect("the recess can be cut"); Some(element_count()) }).unwrap()
    };
    let limit = of_the_chain.max(of_the_later_cut) + 1;
    assert!(of_the_chain + of_the_later_cut >= limit, "{of_the_chain} and {of_the_later_cut}: both fit, or this says nothing");
    assert!(first >= limit, "the first pass has to reach the limit, or this says nothing");

    let profile = TestProfile::new();
    profile.set_element_cap(Some(limit));
    let _element = enter_element();
    let (_, records, _) = mesh_in_element(&data, 103);
    assert_eq!(records, vec![], "the chain was cut again");
    assert!(later().is_some(), "the chain used up the work of the later cut");
}

/// Any other step between the cuts ends the chain: a second pass would leave that step out.
#[test]
fn a_chain_with_another_step_in_it_is_not_cut_again() {
    let union = block("3900.,100.,500.", "600.,300.,200.") + "#301=IFCBOOLEANRESULT(.UNION.,#101,#201);\n";
    let plane = "#211=IFCCARTESIANPOINT((3950.,0.,0.));\n#212=IFCDIRECTION((1.,0.,0.));\n#213=IFCDIRECTION((0.,1.,0.));\n\
                 #214=IFCAXIS2PLACEMENT3D(#211,#212,#213);\n#215=IFCPLANE(#214);\n#210=IFCHALFSPACESOLID(#215,.F.);\n\
                 #301=IFCBOOLEANRESULT(.DIFFERENCE.,#101,#210);\n";
    for step in [union.as_str(), plane] {
        let data = with_step(step);
        let (_, _, work) = mesh(&data, 303);
        let profile = TestProfile::new();
        profile.set_element_cap(Some(work - 1));
        let (_, records, _) = mesh(&data, 303);
        assert_eq!(refused(&records), 1, "{step}{records:?}");
    }
}

/// A chain that is itself a cutter is not cut again: its refused cut stays on record, and
/// so does that of the host, for which nothing is left.
#[test]
fn a_chain_inside_a_second_operand_is_not_cut_again() {
    let data = plate(&[BELOW, ABOVE, OWN]) + &block("1000.,500.,590.", "1000.,1000.,40.")
        + "#402=IFCBOOLEANRESULT(.DIFFERENCE.,#201,#103);\n";
    let (_, _, work) = mesh(&data, 103);
    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (_, records, _) = mesh(&data, 402);
    assert_eq!(refused(&records), 2, "{records:?}");
}

/// The viewer leaves out small cuts by default. The second pass leaves out the same ones.
#[test]
fn a_small_cut_the_viewer_leaves_out_stays_out() {
    let data = with_step(&(block("3500.,2500.,590.", "100.,100.,40.") + "#301=IFCBOOLEANRESULT(.DIFFERENCE.,#101,#201);\n"));
    let (alone, _, _) = mesh(&plate(&[OWN]), 101);
    let in_the_viewer = || {
        let _element = enter_element();
        mesh_by(&BooleanClippingProcessor::with_skip_small_cuts(true), &data, 303)
    };
    let (_, records, work) = in_the_viewer();
    assert_eq!(records, vec![]);
    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (cut, records, _) = in_the_viewer();
    assert_eq!(records, vec![], "the chain was cut again");
    assert_eq!(corners(&cut), corners(&alone));
}

/// A second result counts only if it is no larger than the first and nothing was lost while
/// the operands were read. Otherwise the log stays as it was.
#[test]
fn a_second_result_has_to_be_as_good_as_the_first() {
    let data = plate(&[BELOW, OWN]);
    let (whole, below, cut) = (mesh(&data, 100).0, mesh(&data, 1005).0, mesh(&plate(&[OWN]), 101).0);
    // The only cutter touches, so the second pass hands back the whole plate.
    let again = |first: &Mesh, lost_before: bool| {
        let recorder = BooleanClippingProcessor::new();
        if lost_before {
            recorder.record_failure(BoolOp::Unknown, BoolFailureReason::EmptyOperand);
        }
        let start = recorder.failure_mark();
        recorder.record_failure(BoolOp::Difference, at_the_limit());
        let mut chain = refused_at_once(&whole, &[&below]);
        chain.records.push(start..recorder.failure_mark());
        (chain.cut_again(0, first, &recorder).is_some(), recorder.failure_mark())
    };
    assert_eq!(again(&whole, false), (true, 0));
    assert_eq!(again(&cut, false), (false, 1), "larger than the first");
    assert_eq!(again(&whole, true), (false, 2), "an operand was lost");
}

/// A cut that the first pass made is made again, on a solid that hasn't met the touching
/// cutters. The volumes before the refused cut then agree.
#[test]
fn a_cut_made_before_the_refused_one_is_made_again() {
    let small = [100.0, 590.0, 630.0];
    let (expected, _, _) = mesh(&plate(&[small, OWN]), 102);
    let chain = plate(&[small, BELOW, ABOVE, OWN]);
    let (_, _, work) = mesh(&chain, 104);
    let profile = TestProfile::new();
    profile.set_element_cap(Some(work - 1));
    let (cut, records, _) = mesh(&chain, 104);
    assert_eq!(records, vec![], "the chain was cut again");
    assert_eq!(corners(&cut), corners(&expected));
}

/// The plate, the recess below it, its own, and the plate with a small hole instead.
fn solids() -> [Mesh; 4] {
    let data = plate(&[BELOW, OWN]);
    [mesh(&data, 100).0, mesh(&data, 1005).0, mesh(&data, 2005).0, mesh(&plate(&[[100.0, 590.0, 630.0]]), 101).0]
}

fn at_the_limit() -> BoolFailureReason {
    BoolFailureReason::OperandTooLarge { polys_a: 1, polys_b: 1 }
}

/// Whether the second pass over `cuts` counts: each cutter with what the first pass recorded
/// of it. `first`: what that pass had at the first refused cut, and in the end.
fn counts(whole: &Mesh, cuts: [(&Mesh, Option<BoolFailureReason>); 2], first: &Mesh) -> bool {
    let recorder = BooleanClippingProcessor::new();
    let mut chain = refused_at_once(whole, &[cuts[0].0, cuts[1].0]);
    chain.sound = Some(first.clone());
    for (_, recorded) in cuts {
        let start = recorder.failure_mark();
        if let Some(reason) = recorded {
            recorder.record_failure(BoolOp::Difference, reason);
        }
        chain.records.push(start..recorder.failure_mark());
    }
    chain.cut_again(0, first, &recorder).is_some()
}

/// The passes are compared where both have made the same cuts. What is missing there must
/// not hide behind the recess that only the second pass makes, however large that is.
#[test]
fn the_passes_have_to_agree_up_to_the_refused_cut() {
    let [whole, below, own, notched] = solids();
    let cuts = || [(&below, None), (&own, Some(at_the_limit()))];
    assert!(counts(&whole, cuts(), &whole));
    assert!(!counts(&whole, cuts(), &notched), "a cut of the first pass is missing in the second");
    let larger = [(&own, None), (&below, Some(at_the_limit()))];
    assert!(!counts(&whole, larger, &whole), "a cut took away more than in the first pass");
}

/// A cut made after the refused one had another solid before it than the second time.
#[test]
fn a_chain_with_a_cut_after_the_refused_one_is_not_cut_again() {
    let [whole, below, own, _] = solids();
    assert!(!counts(&whole, [(&below, Some(at_the_limit())), (&own, None)], &whole));
}

/// A second pass only helps against the limit.
#[test]
fn a_chain_that_lost_a_cut_for_another_reason_is_not_cut_again() {
    let [whole, below, own, _] = solids();
    let cuts = [(&below, Some(BoolFailureReason::KernelOutputInvalid)), (&own, Some(at_the_limit()))];
    assert!(!counts(&whole, cuts, &whole));
}

/// A cut the kernel isn't sure of leaves no record, but the second pass must not go on
/// as if the cutter had missed.
#[test]
fn an_unsure_cut_ends_the_second_pass() {
    let whole = mesh(&plate(&[OWN]), 100).0;
    let apart = [BoolFailure::new(BoolOp::Difference, BoolFailureReason::NoBoundsOverlap)];
    assert!(after(whole.clone(), GroupCut::Rejected(GroupReject::NoOverlap), &apart).is_some());
    assert!(after(whole, GroupCut::Rejected(GroupReject::Nonconforming), &[]).is_none());
}

/// Nor does a cutter that finds nothing to cut. The first pass may have refused it, and
/// that record would be gone.
#[test]
fn a_cutter_that_changes_nothing_ends_the_second_pass() {
    let whole = mesh(&plate(&[OWN]), 100).0;
    assert!(after(whole.clone(), GroupCut::Cut(whole.clone()), &[]).is_some());
    assert!(after(whole.clone(), GroupCut::Retessellated(whole), &[]).is_none());
}
