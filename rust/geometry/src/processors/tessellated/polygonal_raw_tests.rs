// SPDX-License-Identifier: MPL-2.0

use super::try_parse_raw_indexed_polygonal_face;

#[test]
fn parses_plain_face_and_applies_pn_index_remap() {
    let raw = b"#42 = IFCINDEXEDPOLYGONALFACE((1, 2, 3, 4));";
    assert_eq!(try_parse_raw_indexed_polygonal_face(raw, None), Some(vec![1, 2, 3, 4]));

    // PnIndex maps 0-based CoordIndex positions to 0-based Coordinates positions.
    let pn = [9u32, 4, 2, 7];
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(raw, Some(&pn)),
        Some(vec![10, 5, 3, 8])
    );
    // Out-of-bounds PnIndex corner maps to 0 (invalid corner -> face dropped downstream).
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"#43=IFCINDEXEDPOLYGONALFACE((1, 9, 2));", Some(&pn)),
        Some(vec![10, 0, 5])
    );
}

#[test]
fn rejects_voided_malformed_or_non_positive_faces_for_fallback() {
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(
            b"#44=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3),((4,5,6)));",
            None
        ),
        None
    );
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"#45=IFCINDEXEDPOLYGONALFACE((1,0,3));", None),
        None
    );
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"#46=IFCINDEXEDPOLYGONALFACE((1,2,3)) EXTRA;", None),
        None
    );
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"#47=IFCINDEXEDPOLYGONALFACE((1,2,3,));", None),
        None
    );
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"junk#48=IFCINDEXEDPOLYGONALFACE((1,2,3));", None),
        None
    );
    assert_eq!(
        try_parse_raw_indexed_polygonal_face(b"#=IFCINDEXEDPOLYGONALFACE((1,2,3));", None),
        None
    );
}
