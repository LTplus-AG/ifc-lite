// SPDX-License-Identifier: MPL-2.0
//! STEP text-level primitives shared by the STEP exporter (`step.rs`): string
//! escaping, `#ref` scanning, and the by-index reads and writes of a record's
//! root attributes.
//!
//! Header `FILE_SCHEMA` detection used to live here and is now `schema_detect`.
//! It left because it is not a text EDIT: it reads one fact out of raw bytes
//! before anything is parsed, and unlike everything here it runs on whole
//! uncapped attacker-supplied files.
//!
//! The argument-list SPLIT left too, to `step_slot.rs`, when it grew a grammar
//! check per slot (#4125). It is what the by-index writers here stand on rather
//! than another line utility beside them, and its own header carries the rule
//! that makes them safe.
//!
//! Split out of `step.rs` to keep that file under the module-size ratchet
//! (`rust/processing/tests/module_size_ratchet.rs`). These are self-contained
//! line/string utilities with no dependency on the DATA-section emission
//! orchestration that stays in `step.rs`.

use std::borrow::Cow;
use std::collections::BTreeMap;

use ifc_lite_core::express_id::parse_express_id;
use ifc_lite_core::step_encoding::step_string_literal_end;

use crate::step_record_frame::{record_frame, record_head};
use crate::step_slot::slots_of;

/// The edits that apply to one record, where a caller's attribute mutation and
/// a copy-on-write repointing can both land on it. The repointing wins: it was
/// computed from the caller's value rather than instead of it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn merge_edits<'a>(
    muts: Option<&'a BTreeMap<usize, String>>,
    repointed: Option<&'a BTreeMap<usize, String>>,
) -> Option<Cow<'a, BTreeMap<usize, String>>> {
    match (muts, repointed) {
        (None, None) => None,
        (Some(edits), None) | (None, Some(edits)) => Some(Cow::Borrowed(edits)),
        (Some(muts), Some(repointed)) => {
            let mut merged = muts.clone();
            merged.extend(repointed.iter().map(|(i, v)| (*i, v.clone())));
            Some(Cow::Owned(merged))
        }
    }
}

/// Escape a STEP string literal body: double the apostrophe and reverse
/// solidus, and encode any character outside the basic graphic range as its
/// `\X2\`/`\X4\` control directive — never a raw byte — since ISO 10303-21
/// 6.3.3.4 restricts a literal's plain-text bytes to 32-126. buildingSMART's
/// IFC string-encoding guidance states the same for IFC2X3/IFC4/IFC4X3: a
/// character outside decimal 32-126 "has to be encoded" (e.g. 'Ä' as
/// `\X2\00C4\X0\`). A reader that treats the file's bytes as ISO-8859-1 — the
/// byte encoding the base standard and most real consumers assume — turns a
/// raw UTF-8 multi-byte sequence into mojibake or a broken parse; this exact
/// writer shape is a reported, reproduced defect in real IFC tooling
/// (IfcOpenShell#699/#1016; files rejected by Solibri).
///
/// ASCII control characters (the C0 range plus DEL) take the same directive:
/// a newline goes out as `\X2\000A\X0\`, which `decode_ifc_string` reads
/// back as a newline, and the record stays on one line.
///
/// `pub`, and re-exported from the crate root as `escape_step_string`, so the
/// integration-test binary `tests/step_escape_parity.rs` can pin it to the
/// shared vectors in `tests/fixtures/step_escape_vectors.json` — the same
/// vectors the TypeScript `escapeStepString` is held to, since the two
/// implementations cannot share code (#3300). Only this one function is
/// re-exported, not the whole module, so the rest of `step_text` stays
/// crate-private and the public surface widens by exactly one symbol —
/// narrower than the `pub mod csv_cell` the CSV parity pin already relies on.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            // ISO 10303-21 doubles both the apostrophe and the reverse
            // solidus inside a string literal; each is independent of the
            // other (order in the source string is preserved as-is).
            '\'' => out.push_str("''"),
            '\\' => out.push_str("\\\\"),
            '\u{20}'..='\u{7E}' => out.push(c),
            _ => {
                let cp = c as u32;
                if cp <= 0xFFFF {
                    out.push_str(&format!("\\X2\\{cp:04X}\\X0\\"));
                } else {
                    out.push_str(&format!("\\X4\\{cp:08X}\\X0\\"));
                }
            }
        }
    }
    out
}

/// A STEP string literal: `s` escaped and single-quoted.
pub(crate) fn quoted(s: &str) -> String {
    format!("'{}'", escape(s))
}

/// Collect outgoing `#<digits>` references in a STEP entity line, skipping the
/// contents of single-quoted strings (where a `#` is literal text).
pub(crate) fn refs_in_line(line: &[u8], out: &mut Vec<u32>) {
    let mut discarded = 0usize;
    refs_in_line_counted(line, out, &mut discarded);
}

/// [`refs_in_line`], additionally counting every reference discarded because it
/// exceeded `u32::MAX` (issue #3421/#3752) into `refused`. Used by the two
/// reachability-closure callers ([`crate::step::export_step_with_stats`]'s
/// included-set walk and [`crate::merged::plan::resolve_included`]) so a
/// refusal there — which decides what a filtered/merged export DOES NOT emit —
/// is at least counted, even though the referenced record, being unrepresentable,
/// could never have been a real entity in this model either. Callers that only
/// use the result to decide whether a line names an already-known id (the
/// merged exporter's dropped-container rewrite in `merged/line_edit.rs`) keep
/// calling plain `refs_in_line`: `dropped`/similar sets there only ever hold
/// ids that were themselves scanned successfully (so at most `u32::MAX`), and
/// a ref this function refuses can never equal one of them — refusing it there
/// changes no decision, so counting it would be reporting a no-op.
pub(crate) fn refs_in_line_counted(line: &[u8], out: &mut Vec<u32>, refused: &mut usize) {
    for span in ref_spans(line) {
        match span.id {
            Some(n) => out.push(n),
            // A ref above `u32::MAX` refuses rather than wrapping onto a real
            // low-numbered entity (issue #3421), and is counted (#3752).
            None => *refused += 1,
        }
    }
}

/// One `#<digits>` found by [`ref_spans`]: its byte range and the id, `None`
/// when the digits exceed `u32::MAX`.
pub(crate) struct RefSpan {
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) id: Option<u32>,
}

/// Every `#<digits>` in STEP text, in order, skipping string literals (where a
/// `#` is text; where one ends is the shared rule, so `''` and a `\S\'`
/// operand stay inside it, #7589) and `/* ... */` comments (F4 M-export-b,
/// CORE-1, CORE-8). The one scanner behind the reference collector, the id
/// rewriter and the in-attribute substitution; they were three comment-blind
/// copies, where a `'` in a comment hid every later reference. An unterminated
/// literal or comment runs to the end.
pub(crate) fn ref_spans(bytes: &[u8]) -> impl Iterator<Item = RefSpan> + '_ {
    let mut i = 0;
    std::iter::from_fn(move || {
        while i < bytes.len() {
            match bytes[i] {
                b'\'' => i = step_string_literal_end(bytes, i).unwrap_or(bytes.len()),
                b'/' if bytes.get(i + 1) == Some(&b'*') => {
                    i = ifc_lite_core::skip_step_comment(bytes, i).unwrap_or(bytes.len());
                }
                b'#' => {
                    let digits = bytes[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
                    if digits == 0 {
                        i += 1;
                        continue;
                    }
                    let span = RefSpan { start: i, end: i + 1 + digits, id: parse_express_id(&bytes[i + 1..i + 1 + digits]) };
                    i = span.end;
                    return Some(span);
                }
                _ => i += 1,
            }
        }
        None
    })
}

/// Apply root-attribute edits to a `#id=TYPE(attrs);` line, keeping the source
/// line and COUNTING the refusal when they cannot be applied.
///
/// The edits are refused when the text is not a `#id=TYPE(...)` record at all,
/// or when its argument list could not be scanned into slots
/// ([`split_top_level_args`] refused it). Either way it is a refusal, not a
/// no-op — the caller asked for an edit that is not in the output. Writing the
/// edit anyway is the #2470 shape one level up: an undoubled apostrophe makes a
/// nine-attribute record scan as seven slots, so writing `Description` by index
/// lands on `ObjectPlacement`, deletes the reference that was there, and reports
/// success (#4125).
///
/// An edit whose index is past the record's arity (caller-supplied JSON on the
/// wasm bridge) is refused too: the other edits on the record still apply, the
/// record counts once, and the out-of-range one is not in the output.
///
/// One function, and `refused` rather than an `Option` the caller interprets,
/// because both emit sites need the same PAIR — leave the record as its author
/// wrote it, and say that an edit is missing — and a site that did the first
/// without the second would ship a file that looks like it carried the edit.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn apply_attr_mutations_counted(
    line: &str,
    muts: &BTreeMap<usize, String>,
    refused: &mut usize,
) -> String {
    let edited = record_frame(line).and_then(|frame| {
        let mut args = slots_of(frame.args(line))?;
        for (idx, val) in muts.range(..args.len()) {
            args[*idx] = val;
        }
        if muts.range(args.len()..).next().is_some() {
            *refused += 1;
        }
        Some(frame.with_args(line, &args.join(",")))
    });
    match edited {
        Some(text) => text,
        None => {
            *refused += 1;
            line.to_string()
        }
    }
}

#[cfg(test)]
#[path = "step_text_tests.rs"]
mod tests;

/// Rewrite a record's own id, leaving everything after the `=` untouched.
///
/// For a copy-on-write copy: the body is the original's, byte for byte, with
/// one attribute already replaced, and only the number in front changes.
pub(crate) fn renumber(line: &str, new_id: u32) -> String {
    match record_head(line) {
        Some(head) => format!("#{new_id}{}", line[head.eq..].trim_end()),
        None => line.to_string(),
    }
}

/// One attribute of a `#id=TYPE(args);` line, by position.
///
/// Split from the substitution below so a caller applying two edits to the
/// same attribute can feed the first result into the second, rather than
/// computing both from the original and losing one.
///
/// `None` covers both "that slot is past the end" and "this record's argument
/// list could not be scanned into slots at all". The caller
/// (`step_cow::candidate`) already treats `None` as "this mutation cannot be
/// made" and counts it into `StepStats::copies_refused`, which is the right
/// answer for either: a slot read out of a mis-scanned list is some other
/// attribute's text, and a copy built from it would carry the wrong value.
pub(crate) fn attribute_of(line: &str, index: usize) -> Option<String> {
    let frame = record_frame(line)?;
    slots_of(frame.args(line))?.into_iter().nth(index).map(str::to_owned)
}

/// Replace references inside one attribute, leaving its neighbours alone.
///
/// Rewrites every unquoted `#from` in the attribute to `#to`. Returns the
/// rewritten attribute, or `None` when the attribute does not hold that
/// reference. The caller is expected to treat `None` as "this edit cannot be
/// made" rather than proceeding, because a copy nothing points at is an orphan
/// and a reference to a filtered record is a dangling one.
///
/// A list keeps its order and its other entries: repointing one element of a
/// property set's `HasProperties` must not disturb the rest, or the diff
/// against the source stops being small.
///
/// Text is left alone. A property value reading `'lot #41'` is a sentence, and
/// rewriting inside it would change what the file says rather than what it
/// points at.
pub(crate) fn substitute_ref_in_attr(attr: &str, from: u32, to: u32) -> Option<String> {
    let new = format!("#{to}");
    let mut out = String::with_capacity(attr.len());
    let mut copied = 0usize;
    // `#4` never matches inside `#41`: a span is the whole digit run.
    for span in ref_spans(attr.as_bytes()).filter(|span| span.id == Some(from)) {
        out.push_str(&attr[copied..span.start]);
        out.push_str(&new);
        copied = span.end;
    }
    if copied == 0 {
        return None;
    }
    out.push_str(&attr[copied..]);
    Some(out)
}

/// The scanner a DATA section with no HEADER, or a chunk of one, is read with:
/// from its first byte. `EntityScanner::new` would skip to just past a `DATA`
/// marker in the first
/// [`MAX_HEADER_BYTES`](ifc_lite_core::parser::header::MAX_HEADER_BYTES), which
/// such a section can hold in a record, and hide every record before it.
pub(crate) fn data_scanner<T: AsRef<[u8]> + ?Sized>(section: &T) -> ifc_lite_core::EntityScanner<'_> {
    ifc_lite_core::EntityScanner::new_at(section, 0)
}

/// Make `text`, a whole file whose records start at `data`, its header followed
/// by `section`, the rewritten DATA section. `section` grows by exactly the
/// header, takes it in front and replaces `text`, whose buffer is let go of.
pub(crate) fn put_data_section(text: &mut String, data: usize, mut section: String) {
    section.reserve_exact(data);
    section.insert_str(0, &text[..data]);
    *text = section;
}

/// An [`EntityDecoder`](ifc_lite_core::EntityDecoder) over text with no HEADER,
/// indexed from its first byte as [`data_scanner`] reads it; `visit` sees each
/// record's id and type on the way. `EntityDecoder::new` indexes with
/// `EntityScanner::new` and would miss every record before a `DATA` marker the
/// text holds in a record.
pub(crate) fn data_decoder<'a>(section: &'a str, mut visit: impl FnMut(u32, &str)) -> ifc_lite_core::EntityDecoder<'a> {
    let mut index = ifc_lite_core::EntityIndex::default();
    let mut scanner = data_scanner(section);
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        visit(id, ty);
        index.insert(id, (start, end));
    }
    ifc_lite_core::EntityDecoder::with_index(section, index)
}
