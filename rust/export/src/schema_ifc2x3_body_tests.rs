// SPDX-License-Identifier: MPL-2.0
//! The held section in chunks (#9209 memory fix): every mode writes what the
//! whole section, held in one buffer, writes.

use std::io::Write;

use super::*;
use crate::schema_ifc2x3_placements::place_each_object_once;

/// Records that read differently if cut in the wrong place: a `;` and a `#n=`
/// in a string and in a comment, a record over two lines, a Latin-1 byte.
/// Copy `k` takes ids from `10 * k`, so each wall has its own placement.
fn awkward(copies: u32) -> Vec<u8> {
    let mut section = Vec::new();
    for k in 0..copies {
        let n = |i: u32| 10 * k + i;
        section.extend_from_slice(
            format!("#{}=IFCLOCALPLACEMENT($,$);\n#{}=IFCWALL('a;b #3=IFCWALL(',$,$,$,$,#{},$,$);\n/* #4=IFCWALL(; */\n", n(1), n(2), n(1)).as_bytes(),
        );
        section.extend_from_slice(format!("#{}=IFCWALL('it''s; ", n(5)).as_bytes());
        section.push(0xe9);
        section.extend_from_slice(format!("',$,$,\n$,$,$,$,$);\n#{}=IFCPROPERTYSET('p',$,'n;',$,());\n", n(6)).as_bytes());
    }
    section
}

/// Plain records past the scanner's header window, so a section that starts
/// with them is cut after it as a production section is.
fn filler() -> Vec<u8> {
    let mut section = Vec::new();
    let mut id = 100_000;
    while section.len() <= MAX_HEADER_BYTES + 256 {
        section.extend_from_slice(format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));\n").as_bytes());
        id += 1;
    }
    section
}

/// [`filler`], then `rest`.
fn after_filler(rest: &[u8]) -> Vec<u8> {
    [filler().as_slice(), rest].concat()
}

/// `section` read as text, one char per byte when it is not UTF-8, passed
/// through `pass`, and written back the same way, as the unchunked `Body` did.
fn as_text(section: &[u8], pass: impl FnOnce(&str) -> Option<(String, isize)>) -> (Vec<u8>, isize) {
    let text = crate::schema_ifc2x3_records::text_of(section);
    let widened = matches!(text, std::borrow::Cow::Owned(_));
    let done = pass(&text).and_then(|(body, change)| Some((written_as_read(widened, body)?, change)));
    done.unwrap_or_else(|| (section.to_vec(), 0))
}

/// What [`place_each_object_once`] makes of the whole section.
fn whole_pass(section: &[u8]) -> (Vec<u8>, isize) {
    as_text(section, |text| place_each_object_once(text).map(|p| (p.body, p.added as isize - p.removed as isize)))
}

fn write_in_pieces(body: &mut Body<'_>, section: &[u8], piece: usize) {
    for bytes in section.chunks(piece) {
        body.write_all(bytes).unwrap();
    }
}

fn held_through_body(section: &[u8], piece: usize) -> (Vec<u8>, isize) {
    held_and_cut(section, piece).0
}

/// [`held_through_body`], how many chunks were cut before the end, and
/// whether the cuts stopped.
fn held_and_cut(section: &[u8], piece: usize) -> ((Vec<u8>, isize), usize, bool) {
    let mut out = Vec::new();
    let mut body = Body::new(&mut out, true);
    write_in_pieces(&mut body, section, piece);
    let (cuts, stopped) = (body.cuts(), body.cuts_stopped());
    let change = body.finish().unwrap();
    ((out, change), cuts, stopped)
}

#[test]
fn a_section_the_pass_leaves_alone_is_written_back_byte_for_byte_whatever_the_cuts() {
    let section = after_filler(&awkward(8));
    for piece in [1, 7, 64, 4096, section.len()] {
        let (out, cuts, _) = held_and_cut(&section, piece);
        assert_eq!(out, (section.clone(), 0), "written {piece} bytes at a time");
        if piece <= 64 {
            assert!(cuts > 4, "written {piece} bytes at a time, cut {cuts} times");
        }
    }
}

#[test]
fn a_section_the_pass_adapts_comes_out_as_the_pass_writes_it_whole() {
    // The slab, last, shares the first wall's placement: only the cut
    // chunks read together show it.
    let mut section = after_filler(&awkward(4));
    section.extend_from_slice(b"#99=IFCSLAB('s',$,$,$,$,#1,$,$);\n");
    let expected = whole_pass(&section);
    assert_eq!(expected.1, 1, "the slab gets its own placement");
    for piece in [1, 5, 64, 4096, section.len()] {
        let (out, cuts, _) = held_and_cut(&section, piece);
        assert_eq!(out, expected, "written {piece} bytes at a time");
        if piece <= 64 {
            assert!(cuts > 4, "written {piece} bytes at a time, cut {cuts} times");
        }
    }
}

/// A styled item that names a style in an earlier chunk is wrapped (#10879).
#[test]
fn a_styled_item_whose_style_is_in_another_chunk_is_wrapped_as_the_whole_pass_wraps_it() {
    let mut section = b"#3=IFCSURFACESTYLE('s',.BOTH.,());\n".to_vec();
    section.extend_from_slice(&after_filler(b"#2=IFCSTYLEDITEM($,(#3),'d');\n"));
    let expected = whole_pass(&section);
    assert_eq!(expected.1, 1, "the styled item gets an assignment");
    for piece in [64, 4096] {
        let (out, cuts, _) = held_and_cut(&section, piece);
        assert!(cuts > 0, "written {piece} bytes at a time");
        assert_eq!(out, expected, "written {piece} bytes at a time");
    }
}

/// A chunk that ends inside a record after one of its strings has closed: the
/// scanner hunts on from inside the record and reads the `#3=...;` in that
/// string as a record. A cut there would hide that #9 shares #2's placement.
#[test]
fn a_record_cut_after_a_string_that_reads_as_a_record_is_not_cut_inside() {
    let head = after_filler(b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('xxxxxxxxxxxxxxxxxxxx #3=IFCSLAB(#1); y',$,$");
    let rest = b",$,$,#1,$,$);\n#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n";
    let section = [head.as_slice(), rest].concat();
    let expected = whole_pass(&section);
    assert_eq!(expected.1, 1, "#9 gets its own placement");
    let mut out = Vec::new();
    let mut body = Body::new(&mut out, true);
    body.write_all(&head).unwrap();
    body.write_all(rest).unwrap();
    let change = body.finish().unwrap();
    assert_eq!((out, change), expected);
}

/// The scanner starts a section past a `DATA` marker in its header window,
/// and a later chunk is not a section: a `DATA(...)` record past the window is
/// read as the whole section reads it, and so is one inside it.
#[test]
fn a_data_keyword_is_read_as_the_whole_section_reads_it_wherever_it_falls() {
    let past = after_filler(b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#7=DATA('x');\n#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n");
    let mut inside = b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#7=DATA('x');\n".to_vec();
    inside.extend_from_slice(&after_filler(b"#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n"));
    for section in [past, inside] {
        let expected = whole_pass(&section);
        for piece in [40, 4096] {
            assert_eq!(held_through_body(&section, piece), expected, "written {piece} bytes at a time");
        }
    }
}

/// A malformed record stops the cuts for the rest of the section rather than
/// having every later look scan back to it; the section still comes out as
/// the whole pass writes it.
#[test]
fn a_malformed_record_stops_the_cuts_and_changes_nothing() {
    // The lone quote in #3 is malformed: the scanner drops it and resumes at
    // the next record.
    let mut rest = b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL($,$,$,$,$,#1,$,$);\n#9=IFCSLAB($,$,$,$,$,#1,$,$);\n#3=IFCWALL(a'b,$);\n".to_vec();
    for id in 0..4000 {
        rest.extend_from_slice(format!("#{}=IFCCARTESIANPOINT((0.,0.,0.));\n", 200_000 + id).as_bytes());
    }
    let section = after_filler(&rest);
    let expected = whole_pass(&section);
    assert_eq!(expected.1, 1, "the slab gets its own placement");
    let (written, _, stopped) = held_and_cut(&section, 64);
    assert!(stopped, "the malformed record stops the cuts");
    assert_eq!(written, expected);
}

/// A first chunk whose records after the first are ones the scanner refuses
/// (an id past u32) gives up cutting rather than scanning back to its start
/// every chunk.
#[test]
fn a_first_chunk_with_nothing_to_cut_after_gives_up() {
    let mut section = b"#1=IFCLOCALPLACEMENT($,$);\n".to_vec();
    while section.len() <= MAX_HEADER_BYTES + 8192 {
        section.extend_from_slice(b"#99999999999=IFCCARTESIANPOINT((0.,0.,0.));\n");
    }
    let (written, _, stopped) = held_and_cut(&section, 64);
    assert!(stopped, "the cuts stop");
    assert_eq!(written, whole_pass(&section));
}

/// A `DATA` marker in the header window, whose reach in bytes depends on how
/// the rest of the section is read, stops the cuts; one past the window does
/// not.
#[test]
fn a_data_keyword_in_the_header_window_stops_the_cuts() {
    let mut inside = b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#7=DATA('x');\n".to_vec();
    inside.extend_from_slice(&after_filler(b"#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n"));
    let (written, _, stopped) = held_and_cut(&inside, 64);
    assert!(stopped, "a marker inside the window stops the cuts");
    assert_eq!(written, whole_pass(&inside));
    let past = after_filler(b"#7=DATA('x');\n#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n");
    assert!(!held_and_cut(&past, 64).2, "one past it does not");
}

/// One Latin-1 byte late in a section has the whole section read one char
/// per byte, which moves the header window: the first chunk is read the same
/// way, not as the UTF-8 it is on its own.
#[test]
fn a_section_read_one_char_per_byte_is_read_so_in_every_chunk() {
    let mut section = b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL($,$,$,$,$,#1,$,$);\n".to_vec();
    let accents = "\u{e9}".repeat(100);
    let mut id = 300_000;
    while section.len() < 200 * 1024 {
        section.extend_from_slice(format!("#{id}=IFCLABEL('{accents}');\n").as_bytes());
        id += 1;
    }
    // Before the window in the bytes, past it once each byte is a char.
    section.extend_from_slice(b"#7=DATA('x');\n");
    section.extend_from_slice(&filler());
    section.extend_from_slice(b"#8=IFCLABEL('\xe9');\n#9=IFCSLAB($,$,$,$,$,#1,$,$);\n");
    let expected = whole_pass(&section);
    assert_eq!(expected.1, 1, "the slab gets its own placement");
    for piece in [64, 4096] {
        assert_eq!(held_through_body(&section, piece), expected, "written {piece} bytes at a time");
    }
}

/// A section the placement pass adapts, cut many times when written in small pieces.
fn adapted_section() -> Vec<u8> {
    let mut section = after_filler(&awkward(4));
    section.extend_from_slice(b"#99=IFCSLAB('s',$,$,$,$,#1,$,$);\n");
    section
}

/// A deferred pass sees the whole section, joined, and the placement pass
/// adapts what it writes.
#[test]
fn a_deferred_pass_reads_the_joined_section_and_the_pass_adapts_its_output() {
    let section = adapted_section();
    let rename = |text: &str| Some((text.replace("IFCPROPERTYSET('p'", "IFCPROPERTYSET('q'"), 0));
    let expected = as_text(&section, |text| {
        let renamed = rename(text)?.0;
        let placed = place_each_object_once(&renamed)?;
        Some((placed.body, placed.added as isize - placed.removed as isize))
    });
    assert_eq!(expected.1, 1);
    for piece in [64, section.len()] {
        let mut out = Vec::new();
        let mut body = Body::for_conversion(&mut out, true, true, None);
        write_in_pieces(&mut body, &section, piece);
        assert!(piece == section.len() || body.cuts() > 4);
        let mut seen = 0;
        let mut deferred = |text: &str| {
            seen = text.len();
            Ok(rename(text))
        };
        let mut headed = false;
        let change = body.finish_with_header(Some(&mut deferred), &mut |_, _| { headed = true; Ok(()) }, &mut Vec::new()).unwrap();
        assert_eq!(seen, crate::schema_ifc2x3_records::text_of(&section).len(), "the deferred pass reads the whole section");
        assert!(headed);
        assert_eq!((out, change), expected, "written {piece} bytes at a time");
    }
}

/// A byte rewrite of the held section sees all of it, and the cuts stop.
#[test]
fn a_held_rewrite_reads_the_joined_section() {
    let section = adapted_section();
    let mut out = Vec::new();
    let mut body = Body::for_conversion(&mut out, true, true, None);
    write_in_pieces(&mut body, &section, 64);
    assert!(body.cuts() > 4);
    let added = body.rewrite_held(|held| {
        assert_eq!(held, section.as_slice());
        Some(([held, b"#500000=IFCLABEL('x');\n"].concat(), 1))
    });
    assert_eq!((added, body.cuts(), body.cuts_stopped()), (1, 0, true));
    let change = body.finish().unwrap();
    let mut rewritten = section.clone();
    rewritten.extend_from_slice(b"#500000=IFCLABEL('x');\n");
    assert_eq!((out, change), whole_pass(&rewritten));
}

/// Pruning stale type assignments reads the joined section (#11696).
#[test]
fn pruned_type_assignments_read_the_joined_section() {
    let mut section = adapted_section();
    section.extend_from_slice(b"#700=IFCWALLTYPE('t',$,$,$,$,$,$,$,$,.NOTDEFINED.);\n#701=IFCRELDEFINESBYTYPE('r',$,$,$,(#2,#12),#700);\n");
    let omitted: HashSet<u32> = [12].into();
    let expected = as_text(&section, |text| {
        let (pruned, _, losses) = crate::schema_unrooted_upgrade::prune_with_issue(text, &omitted, "IFC2X3", 11500)?;
        let placed = place_each_object_once(&pruned)?;
        Some((placed.body, placed.added as isize - placed.removed as isize - losses.len() as isize))
    });
    assert_ne!(expected.0, whole_pass(&section).0, "the prune changes the section");
    let mut out = Vec::new();
    let mut body = Body::for_conversion(&mut out, true, false, None);
    write_in_pieces(&mut body, &section, 64);
    assert!(body.cuts() > 4);
    body.prune_type_assignments("IFC2X3", omitted);
    let change = body.finish().unwrap();
    assert_eq!((out, change), expected);
}

/// The conversion checks with nothing deferred leave the section in chunks;
/// the header is still written before it.
#[test]
fn checks_with_nothing_deferred_write_the_section_as_the_whole_pass_does() {
    for section in [after_filler(&awkward(4)), adapted_section()] {
        let mut checks = crate::schema_enum::ConversionChecks::new(Default::default());
        let mut out = Vec::new();
        let mut body = Body::for_conversion(&mut out, true, false, None);
        write_in_pieces(&mut body, &section, 64);
        assert!(body.cuts() > 4);
        let (change, _) = checks
            .finish_with_header(body, None, crate::step_ids::IdAllocator::after(1_000_000), &mut |out, _, _| out.write_all(b"HEADER;\n"))
            .unwrap();
        let (bytes, delta) = whole_pass(&section);
        assert_eq!((out, change), ([b"HEADER;\n".as_slice(), &bytes].concat(), delta));
    }
}
