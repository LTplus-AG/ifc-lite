// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14734: an operand INSIDE a cutter that gives no solid without an error (a
//! reference that does not resolve, a type nothing meshes, an empty profile, a
//! half-space without a readable plane) was left out alone. As the hole of a
//! cutter that cut more from the host than the file does, and as the first
//! operand of one it deleted the host.
//!
//! The host is a 4 x 4 x 1 box, volume 16. The cutter A is a 2 x 2 column
//! through its middle (removes 4), B a 1 x 1 column through the middle of A
//! (its hole), and C a 0.5 x 0.5 column near a corner, clear of both.
//! 13 is the host cut as authored, 12 the over-cut, 16 the host kept whole.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{BoolFailureReason, GeometryRouter, Mesh};

/// Host `#6`, A `#14`, B `#16`, C `#19`, and a 5 x 5 column `#22` around the
/// host. The columns run from z = -1 to z = 2.
const SOLIDS: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.);\n\
#6=IFCEXTRUDEDAREASOLID(#5,#4,#2,1.);\n\
#11=IFCCARTESIANPOINT((0.,0.,-1.));\n\
#12=IFCAXIS2PLACEMENT3D(#11,#2,#3);\n\
#13=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);\n\
#14=IFCEXTRUDEDAREASOLID(#13,#12,#2,3.);\n\
#15=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#16=IFCEXTRUDEDAREASOLID(#15,#12,#2,3.);\n\
#17=IFCCARTESIANPOINT((-1.4,-1.4,-1.));\n\
#18=IFCAXIS2PLACEMENT3D(#17,#2,#3);\n\
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);\n\
#19=IFCEXTRUDEDAREASOLID(#20,#18,#2,3.);\n\
#21=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,5.,5.);\n\
#22=IFCEXTRUDEDAREASOLID(#21,#12,#2,3.);\n";

/// What C removes from the host.
const C: f64 = 0.25;

/// Mesh `#id` of `SOLIDS` plus `tail`: its volume (an error stays one) and
/// the recorded losses.
fn mesh(tail: &str, id: u32) -> (Result<f64, String>, Vec<BoolFailureReason>) {
    let data = format!("{SOLIDS}{tail}");
    let mut decoder = EntityDecoder::new(&data);
    let entity = decoder.decode_by_id(id).expect("the item decodes");
    let router = GeometryRouter::new();
    let result: ifc_lite_geometry::Result<Mesh> = router.process_representation_item(&entity, &mut decoder);
    let failures = router.take_csg_failures().into_values().flatten().map(|failure| failure.reason).collect();
    (result.map(|mesh| mesh_volume(&mesh)).map_err(|error| error.to_string()), failures)
}

/// Item `#50` of `tail` encloses `expected`, with exactly one recorded loss.
fn assert_one_loss(tail: &str, expected: f64, what: &str) -> BoolFailureReason {
    let (volume, mut failures) = mesh(tail, 50);
    let volume = volume.unwrap_or_else(|error| panic!("{what}: no mesh: {error}; {failures:?}"));
    assert!((volume - expected).abs() < 1e-3, "{what}: volume {volume}, expected {expected}; {failures:?}");
    assert_eq!(failures.len(), 1, "{what}: one loss, one record: {failures:?}");
    failures.remove(0)
}

/// Every way an operand `#30` can give no solid without an error: what it is
/// written as in the boolean, and the records it needs.
fn lost_operands() -> Vec<(&'static str, &'static str, String)> {
    // A circle of 300 points: over the 256 vertices a boundary may have.
    let ring: Vec<String> = (0..300)
        .map(|i| {
            let (sin, cos) = (f64::from(i) * std::f64::consts::TAU / 300.0).sin_cos();
            format!("#{}=IFCCARTESIANPOINT(({:.6},{:.6}));\n", 1000 + i, 0.5 * cos, 0.5 * sin)
        })
        .collect();
    let refs: Vec<String> = (0..300).chain([0]).map(|i| format!("#{}", 1000 + i)).collect();
    let plane = "#31=IFCCARTESIANPOINT((0.,0.,0.5));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n";
    vec![
        ("a reference that is not in the file", "#99", String::new()),
        ("no reference", "$", String::new()),
        (
            "an empty profile",
            "#30",
            "#31=IFCPOLYLINE(());\n#32=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#31);\n\
#30=IFCEXTRUDEDAREASOLID(#32,#12,#2,3.);\n"
                .into(),
        ),
        (
            "an open surface",
            "#30",
            "#30=IFCSURFACEOFLINEAREXTRUSION(#15,#12,#2,1.);\n".into(),
        ),
        ("a half-space without a plane", "#30", "#30=IFCHALFSPACESOLID(#99,.F.);\n".into()),
        (
            "a half-space with too long a boundary",
            "#30",
            format!(
                "{plane}{}#34=IFCPOLYLINE(({}));\n#30=IFCPOLYGONALBOUNDEDHALFSPACE(#33,.F.,#4,#34);\n",
                ring.concat(),
                refs.join(",")
            ),
        ),
    ]
}

#[test]
fn issue_14734_the_fixtures_cut_as_authored() {
    let (volume, failures) =
        mesh("#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#16);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n", 50);
    assert!((volume.expect("meshes") - 13.0).abs() < 1e-3, "a cutter with its hole");
    assert!(failures.is_empty(), "{failures:?}");
    let (volume, _) = mesh("#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#19);\n", 50);
    assert!((volume.expect("meshes") - (16.0 - C)).abs() < 1e-3, "the second cutter");
}

#[test]
fn issue_14734_a_cutter_whose_hole_is_lost_is_dropped_whole() {
    let unsupported = |name: &str| BoolFailureReason::UnsupportedOperand(name.into());
    let empty = || BoolFailureReason::EmptyOperand;
    let reasons = [
        empty(), empty(), empty(),
        unsupported("IfcSurfaceOfLinearExtrusion"),
        unsupported("IfcHalfSpaceSolid"),
        BoolFailureReason::KernelError(
            "IfcPolygonalBoundedHalfSpace boundary has 300 vertices, over the 256 cap; host left uncut".into(),
        ),
    ];
    for ((what, operand, records), expected) in lost_operands().into_iter().zip(reasons) {
        let hole = format!("{records}#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,{operand});\n#41=IFCCSGSOLID(#40);\n");
        for cutter in ["#40", "#41"] {
            let tail = format!("{hole}#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,{cutter});\n");
            assert_eq!(assert_one_loss(&tail, 16.0, what), expected, "{what}, {cutter}");
        }
    }
}

#[test]
fn issue_14734_a_dropped_cutter_leaves_the_other_cuts() {
    let tail = "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#99);\n#45=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#19);\n";
    let reason = assert_one_loss(tail, 16.0 - C, "the next cutter still cuts");
    assert_eq!(reason, BoolFailureReason::EmptyOperand);
}

#[test]
fn issue_14734_a_union_loses_only_the_lost_operand_in_either_order() {
    for union in ["#19,#99", "#99,#19"] {
        let union = format!("#39=IFCBOOLEANRESULT(.UNION.,{union});\n");
        // As the cutter it still cuts C.
        let cutter = format!("{union}#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#39);\n");
        assert_one_loss(&cutter, 16.0 - C, &union);
        // As the hole of a cutter it would be too small a hole. 16 is no value
        // from the file, which does not say how large the hole is: it is the
        // one that never cuts too much.
        let hole = format!(
            "{union}#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_one_loss(&hole, 16.0, &union);
    }
}

#[test]
fn issue_14734_a_cutter_without_its_first_operand_keeps_the_host() {
    for base in ["#99", "$"] {
        let tail = format!(
            "#40=IFCBOOLEANRESULT(.DIFFERENCE.,{base},#19);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
        );
        assert_eq!(assert_one_loss(&tail, 16.0, base), BoolFailureReason::EmptyOperand, "{base}");
        // The item's own base is no cutter: there is no host to keep.
        let (volume, _) = mesh(&format!("#50=IFCBOOLEANRESULT(.DIFFERENCE.,{base},#19);\n"), 50);
        assert!(volume.is_err(), "{base}: {volume:?}");
    }
}

#[test]
fn issue_14734_a_lost_hole_goes_alone_where_nothing_is_over_cut() {
    // An added solid is added without its hole: 16 + 12 less their overlap 4.
    let hole = "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#99);\n";
    assert_one_loss(&format!("{hole}#50=IFCBOOLEANRESULT(.UNION.,#6,#40);\n"), 24.0, "an added solid");
    // The cutter is the 5 x 5 column less (A less its hole). Without the hole
    // it is smaller, and the host keeps its whole overlap with A.
    let twice = format!(
        "{hole}#41=IFCBOOLEANRESULT(.DIFFERENCE.,#22,#40);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#41);\n"
    );
    assert_one_loss(&twice, 4.0, "a hole in a hole");
}

/// A loss takes no operation with it that does not need the lost operand:
/// `DIFFERENCE(C, lost)` cuts nothing, and A beside it still cuts all it has.
/// Cutting C as well would leave 0.25 less, dropping the whole cutter 16.
#[test]
fn issue_14734_what_does_not_need_the_lost_operand_still_cuts() {
    for (what, operand, records) in lost_operands() {
        let less = format!("{records}#40=IFCBOOLEANRESULT(.DIFFERENCE.,#19,{operand});\n#44=IFCCSGSOLID(#40);\n");
        let cut_by = |cutter: &str| format!("{less}{cutter}#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#41);\n");
        for union in ["#40,#14", "#14,#40", "#44,#14", "#14,#44"] {
            let cutter = format!("#41=IFCBOOLEANRESULT(.UNION.,{union});\n");
            assert_one_loss(&cut_by(&cutter), 12.0, &format!("{what}, {union}"));
        }
        // One operand further in: C less (the lost one less B).
        let inner = format!(
            "#42=IFCBOOLEANRESULT(.DIFFERENCE.,{operand},#16);\n#43=IFCBOOLEANRESULT(.DIFFERENCE.,#19,#42);\n"
        );
        for union in ["#43,#14", "#14,#43"] {
            let cutter = format!("{inner}#41=IFCBOOLEANRESULT(.UNION.,{union});\n");
            assert_one_loss(&cut_by(&cutter), 12.0, &format!("{what}, one further in, {union}"));
        }
        // A later step of the same spine still takes B out of A.
        let cutter = "#42=IFCBOOLEANRESULT(.UNION.,#40,#14);\n#41=IFCBOOLEANRESULT(.DIFFERENCE.,#42,#16);\n";
        assert_one_loss(&cut_by(cutter), 13.0, &format!("{what}, a longer spine"));
    }
}

/// The same three DIFFERENCEs deep: the host less (the 5 x 5 column less (A
/// less a union)). Without `DIFFERENCE(B, lost)` the union is the 0.25 x 0.25
/// column in A, so the host keeps 4 less 0.0625.
#[test]
fn issue_14734_a_union_in_the_hole_of_a_hole_keeps_its_other_operand() {
    let small = "#24=IFCCARTESIANPOINT((0.7,0.7,-1.));\n#25=IFCAXIS2PLACEMENT3D(#24,#2,#3);\n\
#26=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.25,0.25);\n#27=IFCEXTRUDEDAREASOLID(#26,#25,#2,3.);\n";
    for union in ["#40,#27", "#27,#40"] {
        let tail = format!(
            "{small}#40=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#99);\n#41=IFCBOOLEANRESULT(.UNION.,{union});\n\
#42=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#41);\n#43=IFCBOOLEANRESULT(.DIFFERENCE.,#22,#42);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#43);\n"
        );
        assert_one_loss(&tail, 4.0 - 0.0625, union);
    }
}

/// An INTERSECTION is no larger than the operand that was read, whichever
/// comes first. As the hole of a cutter: empty where that operand is empty, so
/// that all of A cuts, and B where it is B.
#[test]
fn issue_14734_an_intersection_with_a_lost_operand_is_its_other_operand() {
    // B less a bounded half-space around all of it (#14808).
    let covered = "#71=IFCCARTESIANPOINT((0.,0.,-2.));\n#72=IFCAXIS2PLACEMENT3D(#71,#2,#3);\n#73=IFCPLANE(#72);\n\
#74=IFCCARTESIANPOINT((-1.,-1.));\n#75=IFCCARTESIANPOINT((1.,-1.));\n#76=IFCCARTESIANPOINT((1.,1.));\n\
#77=IFCCARTESIANPOINT((-1.,1.));\n#78=IFCPOLYLINE((#74,#75,#76,#77,#74));\n\
#70=IFCPOLYGONALBOUNDEDHALFSPACE(#73,.F.,#4,#78);\n#38=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#70);\n";
    let apart = "#38=IFCBOOLEANRESULT(.INTERSECTION.,#16,#19);\n";
    let whole = "#38=IFCEXTRUDEDAREASOLID(#15,#12,#2,3.);\n";
    for (what, read, expected) in [("B and C apart", apart, 12.0), ("B clipped away", covered, 12.0), ("B", whole, 13.0)] {
        // `UNION(B, lost)`, and the lost operand itself.
        for lost in ["#37", "#99"] {
            for operands in [format!("#38,{lost}"), format!("{lost},#38")] {
                let tail = format!(
                    "{read}#37=IFCBOOLEANRESULT(.UNION.,#16,#99);\n#39=IFCBOOLEANRESULT(.INTERSECTION.,{operands});\n\
#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
                );
                let (volume, failures) = mesh(&tail, 50);
                let volume = volume.unwrap_or_else(|error| panic!("{what}, {operands}: {error}; {failures:?}"));
                assert!(
                    (volume - expected).abs() < 1e-3,
                    "{what}, {operands}: volume {volume}, expected {expected}; {failures:?}"
                );
            }
        }
    }
}

/// A polygonal half-space whose boundary does not read clips by its whole
/// plane. That is too much off the hole of a cutter, which then cuts too much.
#[test]
fn issue_14734_an_unbounded_clip_does_not_shrink_a_hole() {
    let clip = "#31=IFCCARTESIANPOINT((0.,0.,0.5));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n\
#30=IFCPOLYGONALBOUNDEDHALFSPACE(#33,.F.,#4,#99);\n";
    let tail = format!(
        "{clip}#39=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#30);\n#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
    );
    let reason = assert_one_loss(&tail, 13.0, "the hole stays whole");
    assert_eq!(reason, BoolFailureReason::UnsupportedOperand("IfcPolygonalBoundedHalfSpace".into()));
    // Off the cutter itself it only cuts less: the lower half of A.
    let tail = format!(
        "{clip}#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#30);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n"
    );
    let reason = assert_one_loss(&tail, 14.0, "a cutter clipped too far");
    assert_eq!(reason, BoolFailureReason::PolygonalBoundedHalfSpaceFallback);
}

/// A clip that empties a cutter leaves nothing to cut with. A plane 2 mm below
/// the foot of A counted as on its face, and A came back, where the file cuts
/// nothing.
#[test]
fn issue_14734_a_clip_that_empties_a_cutter_does_not_restore_it() {
    for z in ["-1.002", "-2."] {
        let plane = format!("#31=IFCCARTESIANPOINT((0.,0.,{z}));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n");
        let cut = "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#30);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n";
        // Without its boundary the half-space clips by its whole plane. How
        // much of A the file leaves is not known: 16 is our cautious choice,
        // which never cuts too much, and no value from the file.
        let tail = format!("{plane}#30=IFCPOLYGONALBOUNDEDHALFSPACE(#33,.F.,#4,#99);\n{cut}");
        let reason = assert_one_loss(&tail, 16.0, z);
        assert_eq!(reason, BoolFailureReason::PolygonalBoundedHalfSpaceFallback, "{z}");
        // A plain half-space does the same as authored.
        let (volume, failures) = mesh(&format!("{plane}#30=IFCHALFSPACESOLID(#33,.F.);\n{cut}"), 50);
        let volume = volume.expect("meshes");
        assert!((volume - 16.0).abs() < 1e-3, "{z}: volume {volume}, expected 16; {failures:?}");
    }
}

/// The same clip off the item itself, or off the hole of a cutter, is exact
/// too: nothing is left of the item, and a cutter without its hole cuts whole.
#[test]
fn issue_14734_a_clip_that_empties_the_item_or_a_hole_is_exact() {
    let clip = |z: &str| {
        format!("#31=IFCCARTESIANPOINT((0.,0.,{z}));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n\
#30=IFCHALFSPACESOLID(#33,.F.);\n")
    };
    let item = format!("{}#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#30);\n", clip("-0.002"));
    let hole = format!(
        "{}#39=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#30);\n#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n",
        clip("-1.002")
    );
    for (what, tail, expected) in [("the item", item, 0.0), ("a hole", hole, 12.0)] {
        let (volume, failures) = mesh(&tail, 50);
        let volume = volume.expect("meshes");
        assert!((volume - expected).abs() < 1e-3, "{what}: volume {volume}, expected {expected}; {failures:?}");
    }
}

/// KNOWN LIMIT, not what the file says. A half-space with a boundary that covers
/// only part of a cutter: the four columns beside A go, and A stays. That result
/// has a fifth of the triangles and is refused, and the clip by the whole plane
/// then empties the cutter. It comes back whole, columns included, as on main
/// before #14734: 88 where the file leaves 92.
///
/// As the hole of a cutter the same solid also stays whole, on a record that
/// does not call the half-space unreadable: 8 where the file leaves 4.
#[test]
fn issue_14734_known_limit_a_refused_bounded_clip_leaves_its_host_whole() {
    let mut tail = String::from(
        "#31=IFCCARTESIANPOINT((0.,0.,-1.002));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n\
#34=IFCCARTESIANPOINT((3.,-2.));\n#35=IFCCARTESIANPOINT((11.,-2.));\n#36=IFCCARTESIANPOINT((11.,2.));\n\
#37=IFCCARTESIANPOINT((3.,2.));\n#38=IFCPOLYLINE((#34,#35,#36,#37,#34));\n\
#30=IFCPOLYGONALBOUNDEDHALFSPACE(#33,.F.,#4,#38);\n#7=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,24.,4.);\n\
#8=IFCEXTRUDEDAREASOLID(#7,#4,#2,1.);\n",
    );
    let mut cutter = 14;
    for (i, x) in [4, 6, 8, 10].into_iter().enumerate() {
        let id = 60 + 4 * i;
        tail += &format!(
            "#{id}=IFCCARTESIANPOINT(({x}.,0.,-1.));\n#{}=IFCAXIS2PLACEMENT3D(#{id},#2,#3);\n\
#{}=IFCEXTRUDEDAREASOLID(#15,#{},#2,3.);\n#{}=IFCBOOLEANRESULT(.UNION.,#{cutter},#{});\n",
            id + 1, id + 2, id + 1, id + 3, id + 2
        );
        cutter = id + 3;
    }
    tail += &format!("#40=IFCBOOLEANRESULT(.DIFFERENCE.,#{cutter},#30);\n");
    // Host #6 reaches A alone, and 12 is exact. #8, 24 long, reaches the columns
    // too, each 1 of its volume.
    let columns = 4.0;
    for (host, exact, over_cut) in [(6, 12.0, 0.0), (8, 92.0, columns)] {
        let (volume, failures) = mesh(&format!("{tail}#50=IFCBOOLEANRESULT(.DIFFERENCE.,#{host},#40);\n"), 50);
        let volume = volume.expect("meshes");
        let today = exact - over_cut;
        assert!((volume - today).abs() < 1e-3, "host #{host}: volume {volume}, today {today}, exact {exact}; {failures:?}");
        assert!(
            failures.contains(&BoolFailureReason::PolygonalBoundedHalfSpaceFallback),
            "host #{host}: {failures:?}"
        );
    }
    // The hole of a 26 x 5 column around #8, which is then left with that hole.
    tail += "#80=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,26.,5.);\n#81=IFCEXTRUDEDAREASOLID(#80,#12,#2,3.);\n\
#82=IFCBOOLEANRESULT(.DIFFERENCE.,#81,#40);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#8,#82);\n";
    let (volume, failures) = mesh(&tail, 50);
    let volume = volume.expect("meshes");
    let (exact, today) = (4.0, 4.0 + columns);
    assert!((volume - today).abs() < 1e-3, "as a hole: volume {volume}, today {today}, exact {exact}; {failures:?}");
    assert!(!failures.iter().any(|reason| matches!(reason, BoolFailureReason::UnsupportedOperand(_))), "{failures:?}");
    assert!(failures.iter().any(|reason| matches!(reason, BoolFailureReason::KernelError(_))), "{failures:?}");
}

/// A bounded half-space around all of a hole leaves nothing of it, and A cuts
/// whole. Only a clip that failed keeps the hole.
#[test]
fn issue_14734_a_hole_that_its_own_clip_removes_is_gone() {
    let tail = "#31=IFCCARTESIANPOINT((0.,0.,-2.));\n#32=IFCAXIS2PLACEMENT3D(#31,#2,#3);\n#33=IFCPLANE(#32);\n\
#34=IFCCARTESIANPOINT((-1.,-1.));\n#35=IFCCARTESIANPOINT((1.,-1.));\n#36=IFCCARTESIANPOINT((1.,1.));\n\
#37=IFCCARTESIANPOINT((-1.,1.));\n#38=IFCPOLYLINE((#34,#35,#36,#37,#34));\n\
#30=IFCPOLYGONALBOUNDEDHALFSPACE(#33,.F.,#4,#38);\n#39=IFCBOOLEANRESULT(.DIFFERENCE.,#16,#30);\n\
#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n";
    let (volume, failures) = mesh(tail, 50);
    let volume = volume.expect("meshes");
    assert!((volume - 12.0).abs() < 1e-3, "volume {volume}, expected 12; {failures:?}");
    // The clip itself is no loss. The empty hole is recorded as any (#14799).
    assert!(!failures.iter().any(|reason| matches!(reason, BoolFailureReason::UnsupportedOperand(_))), "{failures:?}");
}

/// A hole that was read and is empty is no loss: the file cuts all of A.
#[test]
fn issue_14734_a_hole_that_is_empty_as_authored_drops_nothing() {
    let tail = "#39=IFCBOOLEANRESULT(.INTERSECTION.,#16,#19);\n#40=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#39);\n\
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#40);\n";
    let (volume, failures) = mesh(tail, 50);
    let volume = volume.expect("meshes");
    assert!((volume - 12.0).abs() < 1e-3, "volume {volume}, expected 12; {failures:?}");
}
