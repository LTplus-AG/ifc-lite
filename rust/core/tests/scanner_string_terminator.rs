// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression for #1579: `EntityScanner::find_entity_end` was rewritten from a
//! per-byte scalar walk to a `memchr2` SIMD scan. Its contract must stay
//! byte-identical: a record ends at the first `;` that is OUTSIDE a quoted
//! string, and a doubled `''` inside a string is an escaped quote, not a close.
//! These cases are exercised through the public `build_entity_index` so the
//! record boundaries (byte spans) are asserted end to end. An off-by-one in the
//! terminator scan would split a record at an in-string `;` and mis-index the
//! following entity.

use ifc_lite_core::build_entity_index;

/// The text of every indexed record, by id.
fn records(content: &[u8]) -> Vec<(u32, &str)> {
    let mut out: Vec<(u32, &str)> = build_entity_index(content)
        .into_iter()
        .map(|(id, (start, end))| (id, std::str::from_utf8(&content[start..end]).unwrap()))
        .collect();
    out.sort_unstable();
    out
}

#[test]
fn in_string_semicolons_and_escaped_quotes_do_not_terminate_a_record() {
    // #1's string contains a bare ';', an escaped '' and another ';'. If the
    // scanner stopped at the inner ';', #1's span would be truncated and #2
    // would be mis-indexed.
    let content = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n\
#1=IFCLABEL('a;b '' c;d');\n\
#2=IFCTEXT('plain');\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    assert_eq!(records(content), [(1, "#1=IFCLABEL('a;b '' c;d');"), (2, "#2=IFCTEXT('plain');")]);
}

#[test]
fn trailing_escaped_quote_at_string_end_still_finds_the_terminator() {
    // The closing quote is immediately preceded by an escaped '' (three quotes
    // `'''`: one escaped pair that decodes to a literal quote, then the real
    // close). The scanner must consume the escape, recognize the true closing
    // quote, then find the terminating ';'. A boundary bug here would run the
    // string on and miss #2. Decoded value of #1 is `ab'`.
    let content = b"DATA;\n#1=IFCLABEL('ab''');\n#2=IFCLABEL('next');\nENDSEC;\n";
    assert_eq!(records(content), [(1, "#1=IFCLABEL('ab''');"), (2, "#2=IFCLABEL('next');")]);
}
