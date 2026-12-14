// SPDX-License-Identifier: MPL-2.0
use super::*;

#[test]
fn deterministic_matches_the_typescript_golden_values() {
    // Same vectors as rust/export/src/merged/guid_tests.rs and
    // packages/parser/src/deterministic-global-id.ts.
    assert_eq!(deterministic(""), "1IjrY9muLCZQE2I7v1L6Fe");
    assert_eq!(deterministic("abc"), "3CyRD_hmcIGwa2CMg6S2j2");
}

#[test]
fn placeholder_is_pinned() {
    assert_eq!(placeholder(0), "00000000000000000G0000");
    assert_eq!(placeholder(42), "00000000000000000G000g");
    assert!(is_global_id_shaped(&placeholder(7)));
}

#[test]
fn shaped_and_valid_disagree_exactly_on_the_first_character() {
    let high = "zzzzzzzzzzzzzzzzzzzzzz";
    assert!(is_global_id_shaped(high));
    assert!(!is_valid_global_id(high));
    assert!(is_valid_global_id("3CyRD_hmcIGwa2CMg6S2j2"));
    assert!(!is_global_id_shaped("tooshort"));
    assert!(!is_global_id_shaped("has a space in it here!"));
}

#[test]
fn leading_reads_the_first_string_inside_the_window_only() {
    let line = b"#1=IFCWALL( '3CyRD_hmcIGwa2CMg6S2j2',$);";
    assert_eq!(leading_global_id(line), Some("3CyRD_hmcIGwa2CMg6S2j2"));
    assert_eq!(leading_global_id(b"#1=IFCWALL($);"), None);
    let mut far = b"#1=IFCWALL(".to_vec();
    far.extend(std::iter::repeat_n(b' ', 200));
    far.extend_from_slice(b"'3CyRD_hmcIGwa2CMg6S2j2');");
    assert_eq!(leading_global_id(&far), None);
}

#[test]
fn rendered_reader_and_replacer_recognise_non_conforming_ids() {
    // First char outside 0..=3: shaped, so the merge must still see it.
    let line = "#5=IFCWALL('zzzzzzzzzzzzzzzzzzzzzz',#6,'Wall',$);";
    assert_eq!(read_leading_global_id(line), Some("zzzzzzzzzzzzzzzzzzzzzz"));
    assert_eq!(
        replace_rendered_global_id(line, "10JRGA7NqHOtqjXClEkHK8"),
        "#5=IFCWALL('10JRGA7NqHOtqjXClEkHK8',#6,'Wall',$);"
    );
    assert_eq!(read_leading_global_id("#5=IFCWALL($);"), None);
    assert_eq!(read_leading_global_id("#5=IFCWALL('short',$);"), None);
}

/// Independent decoder, written from the alphabet alone, so the encoder is
/// checked against the inverse of the spec rather than against itself.
fn decode(g: &str) -> u128 {
    let alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
    g.chars().fold(0u128, |acc, c| (acc << 6) | alphabet.find(c).unwrap() as u128)
}

#[test]
fn encode_packs_two_then_twenty_one_times_six_bits() {
    assert_eq!(encode(0), "0".repeat(22));
    assert_eq!(encode(u128::MAX), format!("3{}", "$".repeat(21)));
    assert_eq!(encode(1), format!("{}1", "0".repeat(21)));
    assert_eq!(encode(63), format!("{}$", "0".repeat(21)));
    assert_eq!(encode(64), format!("{}10", "0".repeat(20)));
    assert_eq!(encode(1 << 126), format!("1{}", "0".repeat(21)));
    assert_eq!(encode(1 << 120), format!("01{}", "0".repeat(20)));
}

#[test]
fn encode_round_trips_through_an_independent_decoder() {
    let mut x: u128 = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210;
    for _ in 0..1000 {
        let g = encode(x);
        assert!(is_valid_global_id(&g), "{g}");
        assert_eq!(decode(&g), x, "{g}");
        x = x.wrapping_mul(0x2545_f491_4f6c_dd1d_5851_f42d_4c95_7f2d).wrapping_add(0x1405_7b7e_f767_814f);
    }
}

#[test]
fn deterministic_is_the_encoding_of_its_hash() {
    for seed in ["", "abc", "wall-guid#7"] {
        assert_eq!(deterministic(seed), encode(hash128(seed)));
    }
}

#[test]
fn decode_bits_inverts_encode_and_refuses_invalid_ids() {
    let mut x: u128 = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210;
    for _ in 0..1000 {
        assert_eq!(decode_bits(&encode(x)), Some(x));
        x = x.wrapping_mul(0x2545_f491_4f6c_dd1d_5851_f42d_4c95_7f2d).wrapping_add(0x1405_7b7e_f767_814f);
    }
    assert_eq!(decode_bits(&format!("4{}", "0".repeat(21))), None, "first char carries only 2 bits");
    assert_eq!(decode_bits("short"), None);
    assert_eq!(decode_bits(&format!("0{}", "-".repeat(21))), None);
}

/// A comment in a record head may hold a `(` or a GlobalId-shaped string
/// (#13707): both readers start at the argument list's own `(`.
#[test]
fn leading_readers_skip_head_comments_13707() {
    let id = Some("3CyRD_hmcIGwa2CMg6S2j2");
    let wrong: Vec<_> = [
        "#1 /* ( */ = IFCWALL('3CyRD_hmcIGwa2CMg6S2j2',$);",
        "#1 = /* ( 'zzzzzzzzzzzzzzzzzzzzzz' */ IFCWALL('3CyRD_hmcIGwa2CMg6S2j2',$);",
        "#1 = IFCWALL /* ( 'zzzzzzzzzzzzzzzzzzzzzz' */ ('3CyRD_hmcIGwa2CMg6S2j2',$);",
        "#1=IFCWALL/* ( */('3CyRD_hmcIGwa2CMg6S2j2',$);",
    ]
    .into_iter()
    .map(|line| (line, leading_global_id(line.as_bytes()), read_leading_global_id(line)))
    .filter(|&(_, leading, rendered)| (leading, rendered) != (id, id))
    .collect();
    assert!(wrong.is_empty(), "(line, leading_global_id, read_leading_global_id): {wrong:#?}");
}

/// A bare `TYPE(...)` line and a complex instance still read, as before #13707.
#[test]
fn leading_readers_keep_the_first_paren_for_unparsed_lines_13707() {
    let id = "3CyRD_hmcIGwa2CMg6S2j2";
    let new = "10JRGA7NqHOtqjXClEkHK8";
    let bare = "IFCWALL('3CyRD_hmcIGwa2CMg6S2j2',$)";
    assert_eq!(leading_global_id(bare.as_bytes()), Some(id));
    assert_eq!(read_leading_global_id(bare), Some(id));
    assert_eq!(replace_rendered_global_id(bare, new), "IFCWALL('10JRGA7NqHOtqjXClEkHK8',$)");
    let complex = "#1=(IFCA('3CyRD_hmcIGwa2CMg6S2j2')IFCB());";
    assert_eq!(read_leading_global_id(complex), Some(id));
    assert_eq!(replace_rendered_global_id(complex, new), "#1=(IFCA('10JRGA7NqHOtqjXClEkHK8')IFCB());");
    // A head comment the window cuts reads nothing, not the comment's text.
    let mut cut = b"#1 = /* ( '3CyRD_hmcIGwa2CMg6S2j2' ".to_vec();
    cut.extend(std::iter::repeat_n(b'x', 128));
    cut.extend_from_slice(b" */ IFCWALL('3CyRD_hmcIGwa2CMg6S2j2',$);");
    assert_eq!(leading_global_id(&cut), None);
}
