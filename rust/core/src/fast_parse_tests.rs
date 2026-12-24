// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use std::cell::Cell;

thread_local! {
    static COMMENT_AWARE_CALLS: Cell<usize> = const { Cell::new(0) };
}

pub(super) fn mark_comment_aware_call() {
    COMMENT_AWARE_CALLS.with(|calls| calls.set(calls.get() + 1));
}

fn comment_aware_calls() -> usize {
    COMMENT_AWARE_CALLS.with(Cell::get)
}

/// The #4720 regression was not incorrect output: it put comment detection in
/// every delimiter iteration of the overwhelmingly comment-free point-list
/// path. Keep the dispatch itself observable so reverting #4735 makes this
/// test fail even though both implementations return the same numbers.
#[test]
fn comment_free_lists_stay_out_of_the_comment_aware_loops() {
    COMMENT_AWARE_CALLS.with(|calls| calls.set(0));

    assert_eq!(parse_coordinates_direct(b"((1.,2.,3.))"), [1.0, 2.0, 3.0]);
    assert_eq!(
        parse_coordinates_direct_f64(b"((1.,2.,3.))"),
        [1.0, 2.0, 3.0]
    );
    assert_eq!(parse_indices_direct(b"((1,2,3))"), [0, 1, 2]);
    assert_eq!(comment_aware_calls(), 0);

    assert_eq!(
        parse_coordinates_direct(b"((1.,/* 9 */2.,3.))"),
        [1.0, 2.0, 3.0]
    );
    assert_eq!(
        parse_coordinates_direct_f64(b"((1.,/* 9 */2.,3.))"),
        [1.0, 2.0, 3.0]
    );
    assert_eq!(comment_aware_calls(), 2);
    // The CoordIndex grammar reads trivia between tokens in one pass (#7689),
    // so it has no comment-aware twin to dispatch to.
    assert_eq!(parse_indices_direct(b"((1,/* 9 */2,3))"), [0, 1, 2]);
    assert_eq!(comment_aware_calls(), 2);
}

#[test]
fn test_parse_coordinates_direct() {
    let bytes = b"((0.,0.,150.),(0.,40.,140.),(100.,0.,0.))";
    let coords = parse_coordinates_direct(bytes);

    assert_eq!(coords.len(), 9);
    assert!((coords[0] - 0.0).abs() < 0.001);
    assert!((coords[1] - 0.0).abs() < 0.001);
    assert!((coords[2] - 150.0).abs() < 0.001);
    assert!((coords[3] - 0.0).abs() < 0.001);
    assert!((coords[4] - 40.0).abs() < 0.001);
    assert!((coords[5] - 140.0).abs() < 0.001);
}

#[test]
fn test_parse_indices_direct() {
    let bytes = b"((1,2,3),(2,1,4),(5,6,7))";
    let indices = parse_indices_direct(bytes);

    assert_eq!(indices.len(), 9);
    // Should be 0-based (1-based converted)
    assert_eq!(indices[0], 0); // 1 -> 0
    assert_eq!(indices[1], 1); // 2 -> 1
    assert_eq!(indices[2], 2); // 3 -> 2
    assert_eq!(indices[3], 1); // 2 -> 1
    assert_eq!(indices[4], 0); // 1 -> 0
    assert_eq!(indices[5], 3); // 4 -> 3
}

#[test]
fn test_parse_indices_direct_rejects_out_of_range() {
    // 4294967297 = 2^32 + 1. Wrapping arithmetic would map it to 1 (→ 0
    // after the 1-based fixup), silently aliasing a valid-looking vertex.
    // It is past the index rule's range, so it reads as INVALID_INDEX, the
    // same answer `AttributeValue::parse_index_list` gives (#7689).
    let bytes = b"((4294967297,1,2))";
    let indices = parse_indices_direct(bytes);
    assert_eq!(indices, [INVALID_INDEX, 0, 1], "an oversized index must not wrap to a valid vertex");
}

#[test]
fn test_parse_indices_direct_boundary_values() {
    // 4294967295 = u32::MAX exactly: the last value in range, 0-based MAX - 1.
    // 4294967296 = 2^32: the first past it, INVALID_INDEX.
    // 4294967294 = u32::MAX - 1: in range.
    let bytes = b"((4294967295,4294967296,4294967294))";
    let indices = parse_indices_direct(bytes);
    assert_eq!(indices, vec![u32::MAX - 1, INVALID_INDEX, u32::MAX - 2]);
}

#[test]
fn test_parse_indices_direct_overflow_consumes_all_digits() {
    // An oversized value is one value: the parser resynchronizes on the
    // next one instead of splitting the digits into several bogus indices.
    assert_eq!(parse_indices_direct(b"((4294967296000,2,3))"), [INVALID_INDEX, 1, 2]);
    // Past i64::MAX the tokenizer decides, so the byte grammar defers.
    assert_eq!(parse_indices_direct(b"((99999999999999999999999999,2,3))"), Vec::<u32>::new());
}

#[test]
fn test_parse_indices_direct_matches_old_wrapping_for_in_range_values() {
    // Every valid index parses exactly as the pre-hardening wrapping parse
    // did. `0` is left out: reading it as vertex 1 was the #7689 defect.
    fn old_parse(bytes: &[u8]) -> Vec<u32> {
        let mut result = Vec::new();
        let mut pos = 0;
        let len = bytes.len();
        while pos < len {
            while pos < len && !bytes[pos].is_ascii_digit() {
                pos += 1;
            }
            if pos >= len {
                break;
            }
            let mut value: u32 = 0;
            while pos < len && bytes[pos].is_ascii_digit() {
                value = value
                    .wrapping_mul(10)
                    .wrapping_add((bytes[pos] - b'0') as u32);
                pos += 1;
            }
            result.push(value.saturating_sub(1));
        }
        result
    }

    let cases: &[&[u8]] = &[
        b"((1,2,3),(2,1,4),(5,6,7))",
        b"((1,1,4294967295))",
        b"((429496729,1000000000,999999999))",
        b"((10,200,3000),(40000,500000,6000000))",
    ];
    for bytes in cases {
        assert_eq!(
            parse_indices_direct(bytes),
            old_parse(bytes),
            "in-range parse changed for {:?}",
            std::str::from_utf8(bytes).unwrap()
        );
    }
}

#[test]
fn test_parse_scientific_notation() {
    let bytes = b"((1.5E-10,2.0e+5,-3.14))";
    let coords = parse_coordinates_direct(bytes);

    assert_eq!(coords.len(), 3);
    assert!((coords[0] - 1.5e-10).abs() < 1e-15);
    assert!((coords[1] - 2.0e5).abs() < 1.0);
    assert!((coords[2] - (-std::f32::consts::PI)).abs() < 0.01);
}

#[test]
fn test_parse_negative_numbers() {
    let bytes = b"((-1.0,-2.5,3.0))";
    let coords = parse_coordinates_direct(bytes);

    assert_eq!(coords.len(), 3);
    assert!((coords[0] - (-1.0)).abs() < 0.001);
    assert!((coords[1] - (-2.5)).abs() < 0.001);
    assert!((coords[2] - 3.0).abs() < 0.001);
}

#[test]
fn test_extract_coordinate_list() {
    let entity = b"#78=IFCCARTESIANPOINTLIST3D(((0.,0.,150.),(100.,0.,0.)));";
    let coords = extract_coordinate_list_from_entity(entity).unwrap();

    assert_eq!(coords.len(), 6);
    assert!((coords[0] - 0.0).abs() < 0.001);
    assert!((coords[2] - 150.0).abs() < 0.001);
    assert!((coords[3] - 100.0).abs() < 0.001);
}

/// The CoordList is attribute 0, found by depth: the old first-`((`-to-last-`))`
/// span read an IFC4X3 TagList's digits as coordinates and refused a list
/// written `( (`. Core review behind #4577 (finding 6).
#[test]
fn coordinate_list_is_attribute_zero_found_by_depth() {
    let read = extract_coordinate_list_from_entity;
    let tagged = b"#1=IFCCARTESIANPOINTLIST3D(((0.,1.,2.)),('P9'));";
    assert_eq!(read(tagged).unwrap(), [0.0, 1.0, 2.0]);
    let spaced = b"#1=IFCCARTESIANPOINTLIST3D( /* c) */\t( (0.,1.,2.) ),$);";
    assert_eq!(read(spaced).unwrap(), [0.0, 1.0, 2.0]);
    // A `(` in a head comment does not open the list (the rule
    // `nth_attribute_is_present` uses; a bare `memchr` landed inside it).
    let head = b"#1=IFCCARTESIANPOINTLIST3D /* (v2) */ (((0.,1.,2.)),$);";
    assert_eq!(read(head).unwrap(), [0.0, 1.0, 2.0]);
    assert!(read(b"#1=IFCCARTESIANPOINTLIST3D($,(('P1')));").is_none());
    assert!(read(b"#1=IFCCARTESIANPOINTLIST3D(((0.,1.,2.)").is_none());
}

/// `process_triangulated_faceset_direct` handed the coordinate entity's
/// WHOLE record to `parse_coordinates_direct`, which reads every number it
/// meets: the instance name `78` and the `3` in `IFCCARTESIANPOINTLIST3D`
/// came back as the first two coordinates, 11 floats for 3 points, and every
/// vertex was shifted by two. Reverting the fix fails the `positions`
/// assertion (it yields `[78.0, 3.0, 0.0, 0.0, 150.0, ...]`).
/// Found by the core review behind #4577 (finding 6).
#[test]
fn process_triangulated_faceset_direct_does_not_read_the_record_prefix_as_coordinates() {
    let faceset = b"#77=IFCTRIANGULATEDFACESET(#78,$,$,((1,2,3)),$);";
    let points: &[u8] = b"#78=IFCCARTESIANPOINTLIST3D(((0.,0.,150.),(0.,40.,140.),(100.,0.,0.)));";
    let mesh =
        process_triangulated_faceset_direct(faceset, |id| (id == 78).then(|| points.to_vec()))
            .expect("a well-formed faceset with a resolvable point list");

    assert_eq!(
        mesh.positions,
        [0.0, 0.0, 150.0, 0.0, 40.0, 140.0, 100.0, 0.0, 0.0]
    );
    assert_eq!(mesh.indices, [0, 1, 2]);
}

/// A point list whose attribute 0 is not a list has no coordinates to
/// read, so the faceset is refused rather than meshed from whatever numbers
/// the record prefix happens to carry.
#[test]
fn process_triangulated_faceset_direct_refuses_a_point_list_without_a_coordinate_span() {
    let faceset = b"#77=IFCTRIANGULATEDFACESET(#78,$,$,((1,2,3)),$);";
    let points: &[u8] = b"#78=IFCCARTESIANPOINTLIST3D($);";
    assert!(process_triangulated_faceset_direct(faceset, |_| Some(points.to_vec())).is_none());
}

#[test]
fn test_should_use_fast_path() {
    assert!(should_use_fast_path("IFCCARTESIANPOINTLIST3D"));
    assert!(should_use_fast_path("IFCTRIANGULATEDFACESET"));
    assert!(should_use_fast_path("IfcTriangulatedFaceSet"));
    assert!(!should_use_fast_path("IFCWALL"));
    assert!(!should_use_fast_path("IFCEXTRUDEDAREASOLID"));
}

/// #4687: a comment inside a coordinate or index list is trivia. Its digits
/// used to become an extra coordinate or index, shifting every one after it.
#[test]
fn issue_4687_a_comment_in_a_coordinate_or_index_list_is_trivia() {
    let plain = b"#5=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));";
    let commented = b"#5=IFCCARTESIANPOINTLIST3D(((0.,0.,0.) /* rev 7 */,(1.,0.,0.),(0.,1.,0.)));";
    assert_eq!(extract_coordinate_list_from_entity(commented), extract_coordinate_list_from_entity(plain));
    assert_eq!(parse_coordinates_direct_f64(b"((0.,0.,0.)/*-.5*/,(1.,0.,0.))"), [0., 0., 0., 1., 0., 0.]);
    assert_eq!(parse_indices_direct(b"((1,2,3) /* face 2 */,(2,1,4))"), [0, 1, 2, 1, 0, 3]);
    // An unterminated comment refuses the list rather than reading its
    // contents, as it does for a coordinate list (#7689).
    assert_eq!(parse_indices_direct(b"((1,2,3) /* 9 9"), Vec::<u32>::new());
}

/// #5266: a dropped comma corrupts one numeric literal into two, e.g.
/// `1.52.3` for what was meant to be `1.52,3`. `fast_float2::parse_partial`
/// parses the `1.52` prefix and reports it consumed, leaving `.3` free to be
/// misread as the START of the next coordinate -- every later value in the
/// list shifts by one position instead of the list being refused. Pins both
/// the non-comment-aware hot loops (`fast_parse.rs`) and their comment-aware
/// twins (`fast_parse_comments.rs`, reached here via the leading `/` in the
/// `_with_comment` cases, which routes through `may_contain_step_comment`).
#[test]
fn issue_5266_corrupted_literal_refuses_the_whole_list_not_split_into_two_coordinates() {
    // Unpatched: parse_coordinates_direct(b"((1.52.3,4.0,5.0))") == [1.52, 0.3, 4.0, 5.0].
    assert_eq!(parse_coordinates_direct(b"((1.52.3,4.0,5.0))"), Vec::<f32>::new());
    assert_eq!(parse_coordinates_direct_f64(b"((1.52.3,4.0,5.0))"), Vec::<f64>::new());

    // Same corrupted literal, forced through the comment-aware twins by a
    // `/* ... */` elsewhere in the same list so `may_contain_step_comment`
    // dispatches to them.
    assert_eq!(
        parse_coordinates_direct(b"((1.52.3,4.0,5.0) /* c */,(6.0,7.0,8.0))"),
        Vec::<f32>::new()
    );
    assert_eq!(
        parse_coordinates_direct_f64(b"((1.52.3,4.0,5.0) /* c */,(6.0,7.0,8.0))"),
        Vec::<f64>::new()
    );

    // Control: a legal comment glued directly onto a numeric literal, with no
    // delimiter before it, must still be accepted -- the fix must not
    // refuse every number a comment touches, only a corrupted one.
    assert_eq!(
        parse_coordinates_direct_f64(b"((1.5/* c */,2.0,3.0))"),
        [1.5, 2.0, 3.0]
    );
}

/// #5266 follow-up: a token the list walk cannot read as one whole STEP
/// literal refuses the list. Before, the walk skipped any byte that did not
/// start a number, so `nan` vanished and every later value shifted left.
#[test]
fn issue_5266_non_step_tokens_refuse_the_list_instead_of_vanishing() {
    for list in [&b"((nan,1.,2.))"[..], b"((inf,1.,2.))", b"((1.,2.,3.x))", b"(($,1.,2.))"] {
        let shown = String::from_utf8_lossy(list);
        assert_eq!(parse_coordinates_direct_f64(list), Vec::<f64>::new(), "{shown}");
        assert_eq!(parse_coordinates_direct(list), Vec::<f32>::new(), "{shown}");
    }
    // The comment-aware twin applies the same rule.
    assert_eq!(parse_coordinates_direct_f64(b"((nan,1.,2.) /* c */)"), Vec::<f64>::new());
    // A missing value, a trailing comma or a missing comma between points
    // would shorten or shift the list, so the tokenizer refuses them and so
    // does the walk.
    for list in [&b"((1.,,2.,3.),(4.,5.,6.))"[..], b"((1.,2.,))", b"((1.,2.,3.)(4.,5.,6.))", b"((,1.))", b"((1.,2.,3.)", b"((1.,2.,3.)))"] {
        assert_eq!(parse_coordinates_direct_f64(list), Vec::<f64>::new(), "{}", String::from_utf8_lossy(list));
    }
    // A refused CoordList is `None` from the entity reader, not an empty
    // success (Claude review on 4b0e3564d).
    assert_eq!(
        extract_coordinate_list_from_entity(b"#1=IFCCARTESIANPOINTLIST3D(((nan,1.,2.)),$);"),
        None
    );
    assert_eq!(
        extract_coordinate_list_from_entity(b"#1=IFCCARTESIANPOINTLIST3D(((0.,1.,2.)),$);"),
        Some(vec![0.0, 1.0, 2.0])
    );
    // A dropped comma with trivia in the gap is still a dropped comma.
    assert_eq!(parse_coordinates_direct_f64(b"((1.52 .3,4.,5.))"), Vec::<f64>::new());
    assert_eq!(parse_coordinates_direct_f64(b"((1.52/*c*/.3,4.,5.))"), Vec::<f64>::new());
    assert_eq!(
        parse_coordinates_direct_f64(b"((1. , 2. /* y */ ,3. ))"),
        [1.0, 2.0, 3.0]
    );
    // Legal forms keep reading, including signs, bare-dot and exponents.
    assert_eq!(
        parse_coordinates_direct_f64(b"((+1.5,.5,-1.E2),(0.,0.,3./* z */))"),
        [1.5, 0.5, -100.0, 0.0, 0.0, 3.0]
    );
}

/// The CoordIndex `(1,2,3)` faces of a triangulated face set record, read
/// by the decoded grammar (`AttributeValue::parse_index_list`). `None` when
/// the record does not decode or attribute 3 is not a list.
fn decoded_coord_index(record: &str) -> Option<Vec<u32>> {
    let mut decoder = crate::EntityDecoder::new(record);
    let entity = decoder.decode_by_id(2).ok()?;
    entity.get(3)?.as_list().map(crate::AttributeValue::parse_index_list)
}

/// #7689 (PROC-14, CORE-12): the raw-byte CoordIndex grammar and the decoded
/// one gave different meshes for the same record. The byte path read `0` as
/// vertex 1, ignored a `-` sign, and flattened every digit run so a face of
/// two or four entries shifted every later triangle; the decoded path padded
/// a short face with vertex 1. Wherever the byte path answers, it must
/// answer exactly what the decoded path does.
#[test]
fn coord_index_byte_grammar_agrees_with_the_decoded_grammar_7689() {
    const BAD: u32 = u32::MAX;
    let cases: &[(&str, Option<&[u32]>)] = &[
        ("((1,2,3),(2,1,4))", Some(&[0, 1, 2, 1, 0, 3])),
        ("( ( 1 , 2 ,3 ) ,\t(2,1,4) )", Some(&[0, 1, 2, 1, 0, 3])),
        ("((1,2,3)/* c */,(2,/* 9 */1,4))", Some(&[0, 1, 2, 1, 0, 3])),
        // `0` and `-2` are not IfcPositiveInteger.
        ("((1,0,3),(1,2,3))", Some(&[0, BAD, 2, 0, 1, 2])),
        ("((1,-2,3),(1,2,3))", Some(&[0, BAD, 2, 0, 1, 2])),
        // A face is LIST [3:3]: a short or long one is one dropped slot,
        // never a shift of the faces after it.
        ("((1,2),(1,2,3))", Some(&[BAD, BAD, BAD, 0, 1, 2])),
        ("((1,2,3,4),(1,2,3))", Some(&[BAD, BAD, BAD, 0, 1, 2])),
        ("((),(1,2,3))", Some(&[BAD, BAD, BAD, 0, 1, 2])),
        // Beyond u32: never wrapped onto a real vertex.
        ("((4294967297,1,2))", Some(&[BAD, 0, 1])),
        ("((99999999999999999999,1,2))", None),
        ("((4294967295,1,2))", Some(&[u32::MAX - 1, 0, 1])),
        // A real is not an index.
        ("((1.,2.,3.),(1,2,3))", Some(&[BAD, BAD, BAD, 0, 1, 2])),
        ("((1,2,3),$)", None),
        ("$", None),
    ];
    for &(coord_index, expected) in cases {
        let record = format!("#2=IFCTRIANGULATEDFACESET(#1,$,.F.,{coord_index},$);");
        let decoded = decoded_coord_index(&record);
        if let Some(expected) = expected {
            assert_eq!(decoded.as_deref(), Some(expected), "decoded grammar, {coord_index}");
        }
        if let Some(fast) = extract_face_indices_from_entity(record.as_bytes()) {
            assert_eq!(Some(fast), decoded, "byte grammar answered differently, {coord_index}");
        }
    }
    // The byte grammar is an accelerator: it must answer for the canonical
    // shapes, not defer everything to the decoded path.
    for coord_index in ["((1,2,3),(2,1,4))", "( ( 1 , 2 ,3 ) ,\t(2,1,4) )", "((1,0,3))", "((1,2))"] {
        let record = format!("#2=IFCTRIANGULATEDFACESET(#1,$,.F.,{coord_index},$);");
        assert!(extract_face_indices_from_entity(record.as_bytes()).is_some(), "{coord_index}");
    }
}

/// Differential sweep for #7689: random CoordIndex text built from index
/// tokens, malformed ones included. Wherever the byte grammar answers, it
/// equals the decoded one.
#[test]
fn coord_index_byte_grammar_matches_decoded_on_random_input_7689() {
    const TOKENS: &[&str] = &[
        "1", "2", "3", "17", "0", "00", "-1", "+2", "4294967295", "4294967296", "1.", "$", "()", "(1)", "",
    ];
    const TRIVIA: &[&str] = &["", "", " ", "\t", "/* c */"];
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % n as u64) as usize
    };
    let (mut answered, mut deferred) = (0, 0);
    for _ in 0..20_000 {
        let faces: Vec<String> = (0..next(5))
            .map(|_| {
                let items: Vec<String> = (0..next(5))
                    .map(|_| format!("{}{}{}", TRIVIA[next(TRIVIA.len())], TOKENS[next(TOKENS.len())], TRIVIA[next(TRIVIA.len())]))
                    .collect();
                format!("({})", items.join(","))
            })
            .collect();
        let record = format!("#2=IFCTRIANGULATEDFACESET(#1,$,.F.,({}),$);", faces.join(","));
        let Some(decoded) = decoded_coord_index(&record) else { continue };
        match extract_face_indices_from_entity(record.as_bytes()) {
            Some(fast) => {
                answered += 1;
                assert_eq!(fast, decoded, "{record}");
            }
            None => deferred += 1,
        }
    }
    assert!(answered > 1_000 && deferred > 1_000, "both paths exercised: answered {answered}, deferred {deferred}");
}

/// `CoordIndex` is read without looking for its end first. The answer must be
/// the one of the former two steps, attribute text by [`crate::StepListItems`]
/// and then the list, also where the record is cut short or something other
/// than the next attribute follows the list.
#[test]
fn coord_index_read_in_one_pass_equals_finding_the_attribute_first() {
    let two_steps = |record: &[u8]| {
        let attribute = crate::StepListItems::of_record(record)?.nth(3)?;
        indices::read_coord_index(attribute)
    };
    let heads = ["#1,$,.F.,", "#1,$,/* , ( */ .F. , ", "#1,'a,(',$,/* c */", "#1,((1.,2.),(3.,4.)),$,", "#1,$,", "#1,$", ""];
    let lists = [
        "((1,2,3),(2,1,4))", " ( (1 ,2,3) ) ", "((1,2,3),(2,1))", "()", "( )", "(())", "((1,2,3)", "((1,2,3)/* c */)",
        "((1,2,3)/* c", "((1,2,-3))", "((1,2,3),)", "$", "", "(1,2,3)", "((1,2,3)))", "(('a',2,3))", "((1,2,3));",
    ];
    let tails = [",$);", ",(1,2,3));", ");", ")", "", " /* , */ ,$);", "/* c */);", " 5,$);", "(1),$);", "$);", ";", "/* c", "/", "'x',$);", ",'open"];
    let (mut read, mut refused) = (0, 0);
    for head in heads {
        for list in lists {
            for tail in tails {
                let record = format!("#2=IFCTRIANGULATEDFACESET({head}{list}{tail}");
                let expected = two_steps(record.as_bytes());
                assert_eq!(extract_face_indices_from_entity(record.as_bytes()), expected, "{record}");
                if expected.is_some() { read += 1 } else { refused += 1 }
            }
        }
    }
    assert!(read > 100 && refused > 100, "both answers exercised: read {read}, refused {refused}");
}

/// The room reserved for the corners must not follow the text behind the list.
#[test]
fn a_long_text_behind_the_index_list_reserves_no_room() {
    let text = "x".repeat(8 << 20);
    for behind in [format!("/* {text} */,$"), format!(",'{text}'"), format!(",({}1)", "1,".repeat(4 << 20))] {
        let record = format!("#2=IFCTRIANGULATEDFACESET(#1,$,.F.,((1,2,3)){behind});");
        let indices = extract_face_indices_from_entity(record.as_bytes()).expect("one triangle");
        assert_eq!(indices, [0, 1, 2]);
        assert!(indices.capacity() <= 16 * 1024, "room for {} corners", indices.capacity());
    }
    // A list longer than the first reserve is still read whole.
    let faces = vec!["(1,2,3)"; 20_000].join(",");
    let record = format!("#2=IFCTRIANGULATEDFACESET(#1,$,.F.,({faces}),$);");
    assert_eq!(extract_face_indices_from_entity(record.as_bytes()), Some([0, 1, 2].repeat(20_000)));
}

/// The direct face-set reader has no `PnIndex` remap, so a face set that has
/// one is refused rather than meshed against the wrong points (#7689 PROC-3).
#[test]
fn process_triangulated_faceset_direct_refuses_pn_index_7689() {
    let points: &[u8] = b"#78=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));";
    let with_pn = b"#77=IFCTRIANGULATEDFACESET(#78,$,$,((1,2,3)),(3,2,1));";
    assert!(process_triangulated_faceset_direct(with_pn, |_| Some(points.to_vec())).is_none());
    let without = b"#77=IFCTRIANGULATEDFACESET(#78,$,$,((1,2,3)),$);";
    assert!(process_triangulated_faceset_direct(without, |_| Some(points.to_vec())).is_some());
}

/// A CoordList point is `LIST [3:3]`. The walk only checked the list's
/// balance, so a two-value point was flattened into the stream and every
/// later vertex shifted one slot: `((1.,2.),(3.,4.,5.))` read as the five
/// values `[1, 2, 3, 4, 5]`, i.e. the points `(1,2,3)` and a dangling `(4,5)`.
/// Values outside a point (depth 0 or 1) and lists nested deeper were taken
/// as coordinates too. Each must refuse the list, comment-aware twin included
/// (#14048).
#[test]
fn coordinate_list_refuses_points_that_are_not_three_values() {
    for list in [
        &b"((1.,2.),(3.,4.,5.))"[..],
        b"((1.,2.,3.),(4.,5.,6.,7.))",
        b"((1.,2.,3.),())",
        b"(1.,2.,3.)",
        b"1.,2.,3.",
        b"((1.,2.,3.),4.)",
        b"(((1.,2.,3.)))",
        b"((1.,2.,3.)),((4.,5.,6.))",
        b"((1.,2.) /* c */,(3.,4.,5.))",
    ] {
        let shown = String::from_utf8_lossy(list);
        assert_eq!(parse_coordinates_direct_f64(list), Vec::<f64>::new(), "{shown}");
        assert_eq!(parse_coordinates_direct(list), Vec::<f32>::new(), "{shown}");
    }
    assert_eq!(
        extract_coordinate_list_from_entity(b"#1=IFCCARTESIANPOINTLIST3D(((1.,2.),(3.,4.,5.)),$);"),
        None
    );
    // Control: well-formed points still read, with trivia between them.
    assert_eq!(
        parse_coordinates_direct_f64(b"( (1.,2.,3.) ,\t(4.,5.,6.) /* c */)"),
        [1., 2., 3., 4., 5., 6.]
    );
}

/// A CoordList is `LIST [1:?]`: an empty outer list is no list of points, so
/// the entity readers refuse it (`None`) rather than answer an empty success
/// (#14048). The control shows a one-point list is still a parse.
#[test]
fn coordinate_list_refuses_an_empty_outer_list() {
    let empty = b"#1=IFCCARTESIANPOINTLIST3D((),$);";
    assert_eq!(extract_coordinate_list_from_entity(empty), None);
    assert_eq!(extract_coordinate_list_from_entity_f64(empty), None);
    assert_eq!(extract_coordinate_list_from_entity(b"#1=IFCCARTESIANPOINTLIST3D(( ),$);"), None);
    let one = b"#1=IFCCARTESIANPOINTLIST3D(((1.,2.,3.)),$);";
    assert_eq!(extract_coordinate_list_from_entity(one), Some(vec![1.0, 2.0, 3.0]));
    assert_eq!(extract_coordinate_list_from_entity_f64(one), Some(vec![1.0, 2.0, 3.0]));
}
