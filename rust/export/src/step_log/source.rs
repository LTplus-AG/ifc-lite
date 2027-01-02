// SPDX-License-Identifier: MPL-2.0
//! The source file as the mutation-log writer reads it: one index pass, then
//! random access to the few records the log touches.
//!
//! Nothing here holds record TEXT. The index is the plain writer's
//! (`crate::step_index::RecordIndex`), plus id lists for the handful
//! of record types the TypeScript exporter looks up by type
//! (`effective.byType.get(...)`). A record's text is read from `content` when
//! it is needed, which is what keeps the pass bounded on a file the host has
//! memory-mapped.

use std::borrow::Cow;
use std::collections::HashMap;

use super::extract::extract_entity;
use super::jsval::JsVal;

/// Record types the port reads by type. Kept to exactly what a phase asks for,
/// so the index does not grow a per-record type column.
const TRACKED: &[&str] = &[
    "IFCRELDEFINESBYTYPE",
    "IFCRELDEFINESBYPROPERTIES",
    "IFCPROPERTYSET",
    "IFCELEMENTQUANTITY",
    "IFCCOMPLEXPROPERTY",
    "IFCPHYSICALCOMPLEXQUANTITY",
    "IFCOWNERHISTORY",
    "IFCPROJECT",
    "IFCGEOMETRICREPRESENTATIONCONTEXT",
    "IFCPROJECTEDCRS",
    "IFCMAPCONVERSION",
    "IFCMAPCONVERSIONSCALED",
    "IFCSIUNIT",
    "IFCCONVERSIONBASEDUNIT",
    "IFCCONVERSIONBASEDUNITWITHOFFSET",
    "IFCDERIVEDUNIT",
    "IFCMONETARYUNIT",
];

pub(crate) struct Source<'a> {
    pub(crate) content: &'a [u8],
    pub(crate) preserve_latin1: bool,
    /// Every record id in file order, a repeated one at its last record: the
    /// order the TypeScript exporter writes them in (`writtenSourceRecords`).
    /// It is the order readers list an element's property sets in, so a save
    /// must not change it (#14624).
    pub(crate) order: Vec<u32>,
    line_of: HashMap<u32, (usize, usize)>,
    /// Highest express id in the file.
    pub(crate) max_id: u32,
    /// Ids of records dropped because a later record has the id
    /// (`crate::step_index`, #7682).
    pub(crate) duplicates: Vec<u32>,
    by_type: HashMap<&'static str, Vec<u32>>,
}

impl<'a> Source<'a> {
    pub(crate) fn index(content: &'a [u8]) -> Self {
        let mut tracked: Vec<(&'static str, u32, usize)> = Vec::new();
        let index = crate::step_index::RecordIndex::build(content, |id, type_name, start| {
            if let Some(t) = TRACKED.iter().find(|t| type_name.eq_ignore_ascii_case(t)) {
                tracked.push((t, id, start));
            }
        });
        let mut by_type: HashMap<&'static str, Vec<u32>> = HashMap::new();
        for (t, id, start) in tracked {
            if index.is_kept(id, start) {
                by_type.entry(t).or_default().push(id);
            }
        }
        let crate::step_index::RecordIndex { order, spans: line_of, max_id, duplicates } = index;
        Source { content, order, line_of, max_id, duplicates, by_type, preserve_latin1: false }
    }

    pub(crate) fn has(&self, id: u32) -> bool {
        self.line_of.contains_key(&id)
    }

    pub(crate) fn span(&self, id: u32) -> Option<(usize, usize)> {
        self.line_of.get(&id).copied()
    }

    /// The record's text, exactly as the file has it.
    pub(crate) fn line(&self, id: u32) -> Option<Cow<'a, str>> {
        let (s, e) = self.span(id)?;
        Some(crate::schema_typed_properties::source_text(&self.content[s..e], self.preserve_latin1))
    }

    /// The record's UPPERCASE type, read off its text.
    pub(crate) fn type_of(&self, id: u32) -> Option<String> {
        let line = self.line(id)?;
        let head = crate::step_record_frame::record_head(&line)?;
        Some(head.type_name(&line).to_ascii_uppercase())
    }

    /// `EntityExtractor.extractEntity` over the record: `(UPPER type, attributes)`.
    pub(crate) fn entity(&self, id: u32) -> Option<(String, Vec<JsVal>)> {
        let line = self.line(id)?;
        extract_entity(&line).map(|(_, ty, attrs)| (ty, attrs))
    }

    /// Ids of a tracked record type, in file order.
    pub(crate) fn of_type(&self, upper: &str) -> &[u32] {
        debug_assert!(TRACKED.contains(&upper), "{upper} is not a tracked type");
        self.by_type.get(upper).map(Vec::as_slice).unwrap_or(&[])
    }
}
