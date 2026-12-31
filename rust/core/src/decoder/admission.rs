// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Input admission and refusal tracking for [`EntityDecoder`].

use super::EntityDecoder;
use crate::error::{Error, Result};
use crate::schema_gen::{AttributeValue, DecodedEntity};

impl EntityDecoder<'_> {
    #[cold]
    #[inline(never)]
    fn refuse_record_in(
        refused_records: &std::sync::Mutex<rustc_hash::FxHashSet<u32>>,
        id: u32,
    ) -> Error {
        Self::note_refused_record(refused_records, id);
        Error::UnrepresentableReal(id)
    }

    /// Count the refusal of record `id`, whichever admission rule refused it.
    pub(super) fn note_refused_record(
        refused_records: &std::sync::Mutex<rustc_hash::FxHashSet<u32>>,
        id: u32,
    ) {
        refused_records
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(id);
    }

    /// Standalone token admission borrowing only `strict_reals` and
    /// `refused_records`, so callers can hold a `HashMap::entry` on `self.cache`
    /// across admission without a second hash probe.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn admit_tokens(
        strict_reals: bool,
        refused_records: &std::sync::Mutex<rustc_hash::FxHashSet<u32>>,
        id: u32,
        ifc_type: crate::IfcType,
        tokens: &[crate::parser::Token<'_>],
    ) -> Result<(DecodedEntity, bool)> {
        let mut unrepresentable = false;
        let attributes = tokens
            .iter()
            .map(|token| AttributeValue::from_token_noting(token, &mut unrepresentable))
            .collect();
        if unrepresentable
            && strict_reals
            && !ifc_type.is_subtype_of(crate::IfcType::IfcObjectDefinition)
        {
            return Err(Self::refuse_record_in(refused_records, id));
        }
        Ok((DecodedEntity::new(id, ifc_type, attributes), unrepresentable))
    }

    /// Convert a parsed record's tokens and apply input admission (#7678):
    /// a strict decoder refuses a record holding a
    /// [`crate::parser::Token::UnrepresentableReal`]. Returns whether it held
    /// one, so the caller keeps such a record out of the cache and a strict
    /// read of the same id on another path still refuses it.
    ///
    /// An object definition (a product, a type, a spatial element) is admitted
    /// even when strict: it carries references and descriptive measures (a
    /// door's `OverallHeight`, a site's `RefElevation`), never geometry, so
    /// refusing it would lose a finite mesh for a value nothing draws.
    #[inline]
    pub(super) fn admit(
        &self, id: u32, ifc_type: crate::IfcType, tokens: &[crate::parser::Token<'_>],
    ) -> Result<(DecodedEntity, bool)> {
        Self::admit_tokens(self.strict_reals, &self.refused_records, id, ifc_type, tokens)
    }

    /// Refuse geometry input (#7678): a geometry decoder (the native
    /// pipeline's jobs, the wasm mesh pre-pass, symbolic extraction) refuses
    /// every record that holds a REAL `f64` cannot represent, with
    /// [`Error::UnrepresentableReal`], instead of reading it as an infinity.
    /// The default stays lossless, so a decoder that is missed behaves as
    /// before rather than silently losing data.
    pub fn with_strict_reals(mut self) -> Self {
        self.enable_strict_reals();
        self
    }

    /// In-place equivalent of [`Self::with_strict_reals`]. Like the builder,
    /// this invalidates pending execution work.
    pub fn enable_strict_reals(&mut self) {
        self.execution_owner.changed();
        self.strict_reals = true;
    }

    /// Whether this decoder refuses unrepresentable reals.
    pub fn strict_reals(&self) -> bool {
        self.strict_reals
    }

    /// Whether this decoder is backed by a sparse-arena index that records misses.
    pub fn is_sparse(&self) -> bool {
        self.sparse_misses.is_some()
    }

    /// Temporarily toggle `strict_reals`, returning the previous setting (internal unit-resolution helper).
    pub(crate) fn replace_strict_reals(&mut self, strict: bool) -> bool {
        std::mem::replace(&mut self.strict_reals, strict)
    }

    /// [`Self::decode_by_id`] read losslessly whatever the mode, for the one
    /// geometry seam that must still see the infinity (D14, see
    /// `ifc_lite_geometry::processors::helpers`). Not cached when it holds one.
    pub fn decode_by_id_lossless(&mut self, entity_id: u32) -> Result<DecodedEntity> {
        let strict = std::mem::replace(&mut self.strict_reals, false);
        let entity = self.decode_by_id(entity_id);
        self.strict_reals = strict;
        entity
    }

    /// Count and return the refusal of record `id` (#7678). For a geometry
    /// reader that refuses a value outside the decoder, such as an `f32`
    /// coordinate-list fast path or a value that narrows to infinity, so the
    /// refusal reaches the refused-element counter like a decode refusal.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn refuse_record(&self, id: u32) -> Error {
        Self::refuse_record_in(&self.refused_records, id)
    }

    /// Distinct input-admission refusals since the last diagnostic drain:
    /// unrepresentable REALs, malformed point/direction leaves (#7678, F3b) or
    /// records too wide to build (#13610).
    pub fn refused_records(&self) -> u64 {
        self.refused_records.lock().unwrap_or_else(std::sync::PoisonError::into_inner).len() as u64
    }

    /// Distinct input-admission refusals (#7678).
    pub fn refused_record_ids(&self) -> Vec<u32> {
        let ids = self.refused_records.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        ids.iter().copied().collect()
    }

    /// Drain diagnostic refusals at an element boundary without changing decoded
    /// entities. Re-reading a refused record in another job counts that job too.
    pub fn take_refused_record_ids(&self) -> Vec<u32> {
        self.refused_records.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
            .drain().collect()
    }

    /// Fast, zero-allocation refusal check for a skipped `(id, start, end)`
    /// span. When the raw bytes are provably free of unrepresentable reals
    /// (under [`Self::with_strict_reals`]), width-limit breaches, and active
    /// read-failure tracking, returns without tokenizing or touching the entity
    /// cache; otherwise delegates to [`Self::decode_at_with_id`] so
    /// `refused_record_ids()` matches full decoding exactly.
    #[inline]
    pub fn check_span_refusal(&mut self, id: u32, start: usize, end: usize) {
        if self.span_may_refuse(start, end) {
            let _ = self.decode_at_with_id(id, start, end);
        }
    }

    /// [`Self::check_span_refusal`] by entity ID for callers holding IDs rather
    /// than byte spans.
    #[inline]
    pub fn check_id_refusal(&mut self, id: u32) {
        if (self.entity_index.is_some() || self.is_injected_override(id))
            && self.cache.contains_key(&id)
        {
            return;
        }
        if self.read_failures.is_some() {
            let _ = self.decode_by_id(id);
            return;
        }
        let Some(raw) = self.get_raw_bytes(id) else {
            return;
        };
        if raw_record_may_refuse(raw, self.strict_reals) {
            let _ = self.decode_by_id(id);
        }
    }

    /// Whether `(start, end)` could possibly trigger a refusal or read-failure
    /// diagnostic when decoded.
    #[inline]
    pub fn span_may_refuse(&self, start: usize, end: usize) -> bool {
        if self.read_failures.is_some() {
            return true;
        }
        self.content
            .get(start..end)
            .is_some_and(|raw| raw_record_may_refuse(raw, self.strict_reals))
    }
}

/// Conservative, zero-allocation check for whether a raw STEP record could
/// trigger [`Error::UnrepresentableReal`] or [`Error::RecordTooWide`].
///
/// Returns `false` only when the record is provably below both width budgets
/// and (when `check_reals` is set) contains no ASCII digits outside `'...'`
/// string literals and `#<digits>` entity references. Any ambiguity returns
/// `true` so the caller falls back to full decoding.
fn raw_record_may_refuse(raw: &[u8], check_reals: bool) -> bool {
    if !check_reals && raw.len() < 2 * crate::limits::MAX_STEP_RECORD_ATTRIBUTES {
        return false;
    }
    if raw.len() >= crate::limits::MAX_STEP_RECORD_TOKENS {
        return true;
    }
    let mut i = 0;
    while i < raw.len() {
        match raw[i] {
            b'(' => {
                i += 1;
                break;
            }
            b'/' if raw.get(i + 1) == Some(&b'*') => return true,
            b'\'' => return true,
            _ => i += 1,
        }
    }
    if i >= raw.len() {
        return true;
    }
    let mut depth = 0usize;
    let mut top_commas = 0usize;
    while i < raw.len() {
        match raw[i] {
            b'\'' => match crate::step_encoding::step_string_literal_end(raw, i) {
                Some(next) => {
                    i = next;
                    continue;
                }
                None => return true,
            },
            b'/' if raw.get(i + 1) == Some(&b'*') => return true,
            b'#' => {
                i += 1;
                while i < raw.len() && raw[i].is_ascii_digit() {
                    i += 1;
                }
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                if depth == 0 {
                    return false;
                }
                depth -= 1;
            }
            b',' => {
                if depth == 0 {
                    top_commas += 1;
                    if top_commas >= crate::limits::MAX_STEP_RECORD_ATTRIBUTES {
                        return true;
                    }
                }
            }
            b'0'..=b'9' if check_reals => return true,
            _ => {}
        }
        i += 1;
    }
    true
}
