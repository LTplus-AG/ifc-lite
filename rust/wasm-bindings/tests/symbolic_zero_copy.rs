// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native integration witness for `SymbolicRepresentationCollection` and its
//! symbolic wrapper types across the public `ifc_lite_wasm` boundary.

use ifc_lite_wasm::{
    SymbolicCircle, SymbolicFillArea, SymbolicPolyline, SymbolicRepresentationCollection,
    SymbolicText,
};

#[test]
fn symbolic_circle_preserves_distinct_center_and_angles_through_collection() {
    let mut collection = SymbolicRepresentationCollection::new();
    collection.add_polyline(SymbolicPolyline::new(
        101,
        "IfcWall".to_string(),
        vec![1.0, 2.0, 4.0, 8.0],
        true,
        3.5,
        "Plan".to_string(),
    ));
    collection.add_circle(SymbolicCircle::new(
        202,
        "IfcColumn".to_string(),
        3.0,
        -7.0,
        0.25,
        11.5,
        0.5,
        2.5,
        "Annotation".to_string(),
    ));

    let p = collection.get_polyline(0).expect("polyline 0");
    assert_eq!(p.express_id(), 101);
    assert_eq!(p.point_count(), 2);
    assert!(p.is_closed());

    let c = collection.get_circle(0).expect("circle 0");
    assert_eq!(c.express_id(), 202);
    assert_eq!(c.ifc_type(), "IfcColumn");
    assert_eq!(c.center_x(), 3.0);
    assert_eq!(c.center_y(), -7.0);
    assert_eq!(c.radius(), 0.25);
    assert_eq!(c.world_y(), 11.5);
    assert_eq!(c.start_angle(), 0.5);
    assert_eq!(c.end_angle(), 2.5);
    assert!(!c.is_full_circle());

    assert_eq!(collection.get_express_ids(), vec![101, 202]);
}

#[test]
fn symbolic_text_unstyled_defaults_and_fill_round_trip_through_collection() {
    let mut collection = SymbolicRepresentationCollection::new();
    collection.add_text(SymbolicText::new(
        303,
        "IfcAnnotation".to_string(),
        12.0,
        -3.5,
        0.6,
        -0.8,
        0.35,
        "A-101".to_string(),
        "top-right".to_string(),
        4.25,
        "Axis".to_string(),
    ));
    collection.add_fill(
        SymbolicFillArea::new(
            404,
            "IfcAnnotationFillArea".to_string(),
            vec![0.0, 0.0, 1.0, 0.0, 1.0, 1.0],
            vec![],
            [0.9, 0.6, 0.3, 0.5],
            2.75,
            "FootPrint".to_string(),
        )
        .with_solid(),
    );

    let t = collection.get_text(0).expect("text 0");
    assert_eq!(t.express_id(), 303);
    assert_eq!(t.x(), 12.0);
    assert_eq!(t.y(), -3.5);
    assert_eq!(t.color_a(), 1.0);
    assert!(t.color_r() < 0.5 && t.color_g() < 0.5 && t.color_b() < 0.5);
    assert_eq!(t.target_px(), 0.0);

    let f = collection.get_fill(0).expect("fill 0");
    assert_eq!(f.express_id(), 404);
    assert!(f.has_solid());
    assert_eq!(f.fill_r(), 0.9);
    assert_eq!(f.fill_a(), 0.5);

    assert_eq!(collection.get_express_ids(), vec![303, 404]);
}
