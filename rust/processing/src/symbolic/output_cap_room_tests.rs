// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Curves and fills against a small injected output bound (#14048).
//!
//! One coordinate is charged 8 bytes and one primitive 64. A line of two points
//! on an `IfcAnnotation` is 280 bytes with its two names.

use crate::symbolic::{
    extract_symbolic_data_into, SymbolicAccumulator, SymbolicFillArea, SymbolicFillStyle,
    SymbolicPolyline, SymbolicTruncationReason,
};

/// `#51` is a door swing: 17 points, 14 of its 16 chords on the arc. `#52` is
/// the same with a last segment that names a point the list does not have.
/// `#59` is a line of two points.
const CURVES: &str = "\
#50=IFCCARTESIANPOINTLIST2D(((0.,0.),(900.,0.),(636.396103067893,636.396103067893),(0.,900.)));
#51=IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,1))),.F.);
#52=IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,9))),.F.);
#53=IFCINDEXEDPOLYCURVE(#50,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,9))),.F.);
#57=IFCCARTESIANPOINT((0.,0.));
#58=IFCCARTESIANPOINT((2000.,0.));
#59=IFCPOLYLINE((#57,#58));
";

/// The accumulator after one annotation at the origin that draws `items`.
fn extract(items: &str, body: &str, byte_limit: usize) -> SymbolicAccumulator {
    let content = format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('output bound'),'2;1');
FILE_NAME('t.ifc','2026-12-22T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#40=IFCLOCALPLACEMENT($,#5);
{CURVES}{body}
#90=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',({items}));
#91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));
#92=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Note',$,$,#40,#91);
ENDSEC;
END-ISO-10303-21;
"
    );
    let mut acc = SymbolicAccumulator::with_limits(1000, byte_limit);
    extract_symbolic_data_into(content.as_bytes(), &mut acc);
    acc
}

fn reason(acc: SymbolicAccumulator) -> Option<SymbolicTruncationReason> {
    let data = acc.into_data().expect("symbolic extraction must complete");
    data.truncated.map(|truncated| truncated.reason)
}

/// A door swing is drawn whole when it fits. When it does not, sampling ends
/// with the first point past the bound.
#[test]
fn a_door_swing_is_sampled_only_as_far_as_it_fits() {
    let acc = extract("#51", "", 600);
    assert_eq!(acc.data.polylines.len(), 1);
    assert_eq!(acc.data.polylines[0].points.len(), 34);
    assert_eq!(reason(acc), None, "the whole swing fits");

    // Room for 20 coordinates. The 11th point is the first that does not fit.
    // With the point the leaf and the swing share, 12 were read. All of them
    // would be 19.
    let acc = extract("#51", "", 64 + 20 * 8);
    assert!(acc.data.polylines.is_empty());
    assert_eq!(acc.bytes, 64 + 24 * 8, "charged for the points read");
    assert_eq!(reason(acc), Some(SymbolicTruncationReason::OutputBytes));
}

/// Points read for a curve that is not drawn count against the bound: after two
/// such curves the line no longer fits. With a larger bound it is drawn.
#[test]
fn a_curve_that_is_not_drawn_counts_against_the_bound() {
    for (what, items, body) in [
        ("indexed curves", "#52,#53,#59", ""),
        (
            "outer boundaries",
            "#70,#71,#59",
            "#70=IFCANNOTATIONFILLAREA(#52,$);\n#71=IFCANNOTATIONFILLAREA(#53,$);",
        ),
        (
            "inner boundaries",
            "#70,#59",
            "#70=IFCANNOTATIONFILLAREA(#51,(#52,#53));",
        ),
    ] {
        let acc = extract(items, body, 2000);
        assert_eq!(acc.data.polylines.len(), 1, "{what}: the line fits");
        assert_eq!(reason(acc), None, "{what}: nothing is cut off");

        let acc = extract(items, body, 400);
        assert_eq!(acc.data.polylines.len(), 0, "{what}: no room is left");
        let reason = reason(acc);
        assert_eq!(
            reason,
            Some(SymbolicTruncationReason::OutputBytes),
            "{what}"
        );
    }
}

/// A fill reads its inner boundaries only as far as they fit: the door swing
/// has 34 coordinates and each round hole 128.
#[test]
fn a_fill_reads_its_holes_only_as_far_as_they_fit() {
    let body = "\
#70=IFCAXIS2PLACEMENT2D(#57,$);
#71=IFCCIRCLE(#70,100.);
#72=IFCCIRCLE(#70,200.);
#73=IFCCIRCLE(#70,300.);
#74=IFCCIRCLE(#70,400.);
#75=IFCANNOTATIONFILLAREA(#51,(#71,#72,#73,#74));";
    let acc = extract("#75", body, 6000);
    assert_eq!(acc.data.fills.len(), 1);
    assert_eq!(acc.data.fills[0].holes_offsets, [17, 81, 145, 209]);
    assert_eq!(reason(acc), None, "four holes fit");

    // Room for 200 coordinates: the second hole is the last one read.
    let acc = extract("#75", body, 64 + 200 * 8);
    assert!(acc.data.fills.is_empty());
    assert_eq!(acc.bytes, 64 + (34 + 2 * 128) * 8, "charged for two holes");
    assert_eq!(reason(acc), Some(SymbolicTruncationReason::OutputBytes));
}

/// The bound charges for coordinates, so a stored outline or fill holds no more
/// than those.
#[test]
fn a_stored_outline_holds_only_its_points() {
    let points = || {
        let mut points = Vec::with_capacity(64);
        points.extend([0.0, 0.0, 1.0, 0.0, 1.0, 1.0]);
        points
    };
    let mut acc = SymbolicAccumulator::with_limits(10, 10_000);
    acc.push_polyline(SymbolicPolyline {
        express_id: 1,
        ifc_type: "IfcAnnotation".to_string(),
        points: points(),
        closed: false,
        world_y: 0.0,
        representation: "Annotation".to_string(),
    });
    acc.push_fill(SymbolicFillArea {
        express_id: 1,
        ifc_type: "IfcAnnotation".to_string(),
        points: points(),
        holes_offsets: Vec::new(),
        style: SymbolicFillStyle::None,
        fill_color: [0.0, 0.0, 0.0, 1.0],
        has_hatching: false,
        hatch_spacing: 0.0,
        hatch_angle: 0.0,
        hatch_angle_secondary: f32::NAN,
        hatch_line_width: 0.0,
        world_y: 0.0,
        representation: "Annotation".to_string(),
    });
    for stored in [&acc.data.polylines[0].points, &acc.data.fills[0].points] {
        assert_eq!(stored.len(), 6);
        assert!(stored.capacity() < 64, "room for {}", stored.capacity());
    }
}
