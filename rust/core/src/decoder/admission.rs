// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Input admission and refusal tracking for [`EntityDecoder`].

use super::EntityDecoder;
use crate::error::{Error, Result};
use crate::limits::MAX_STEP_RETAINED_BYTES;
use crate::schema_gen::{AttributeValue, DecodedEntity};

/// Conservative retained size of a decoded token tree. String literals may
/// expand when invalid UTF-8 becomes replacement characters, hence the 3x
/// charge; STEP escape decoding only shrinks that upper bound.
fn decoded_retained_bytes(tokens: &[crate::parser::Token<'_>]) -> Option<usize> {
    fn add_token(token: &crate::parser::Token<'_>, total: &mut usize) -> Option<()> {
        *total = total.checked_add(std::mem::size_of::<AttributeValue>())?;
        let bytes = match token {
            crate::parser::Token::String(raw) => raw.len().checked_mul(3)?,
            crate::parser::Token::Binary(raw)
            | crate::parser::Token::Enum(raw)
            | crate::parser::Token::UnrepresentableReal(raw) => raw.len(),
            crate::parser::Token::TypedValue(name, args) => {
                for arg in args {
                    add_token(arg, total)?;
                }
                name.len()
            }
            crate::parser::Token::List(items) => {
                for item in items {
                    add_token(item, total)?;
                }
                0
            }
            _ => 0,
        };
        *total = total.checked_add(bytes)?;
        Some(())
    }

    let mut total = 0;
    for token in tokens {
        add_token(token, &mut total)?;
    }
    Some(total)
}

impl EntityDecoder<'_> {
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
        let retained = decoded_retained_bytes(tokens).ok_or_else(|| {
            Error::parse(0, format!("Entity #{id} decoded allocation size overflowed"))
        })?;
        if retained > MAX_STEP_RETAINED_BYTES {
            return Err(Error::parse(
                0,
                format!(
                    "Entity #{id} needs {retained} decoded bytes; maximum is {MAX_STEP_RETAINED_BYTES}"
                ),
            ));
        }

        let mut unrepresentable = false;
        let mut attributes = Vec::new();
        attributes.try_reserve_exact(tokens.len()).map_err(|_| {
            Error::parse(0, format!("Entity #{id} attribute allocation failed"))
        })?;
        for token in tokens {
            attributes.push(
                AttributeValue::try_from_token_noting(token, &mut unrepresentable).map_err(|_| {
                    Error::parse(0, format!("Entity #{id} nested attribute allocation failed"))
                })?,
            );
        }
        if unrepresentable
            && self.strict_reals
            && !ifc_type.is_subtype_of(crate::IfcType::IfcObjectDefinition)
        {
            return Err(self.refuse_record(id));
        }
        Ok((DecodedEntity::new(id, ifc_type, attributes), unrepresentable))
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
        self.refused_records.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id);
        Error::UnrepresentableReal(id)
    }

    /// Distinct input-admission refusals since the last diagnostic drain:
    /// unrepresentable REALs or malformed point/direction leaves (#7678, F3b).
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
}
