// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source-bound inverse StyledItem.Item lookup. No presentation interpretation.
use super::{EntityDecoder, EntityScanner, Error, Result};
use crate::{DecodedEntity, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

const MAX_EDGES: usize = 1_000_000;

impl EntityDecoder<'_> {
    /// Return file-ordered IfcStyledItem ids attached to a representation item.
    /// One lazy index belongs to the shared source columnar index (or this
    /// decoder without one), surviving per-element/batch decoder recreation; failures are
    /// cached too. Refuses sources over 256 MiB, over one million styled-item
    /// reference edges, malformed records, or over 64 styles on one item.
    /// A refusal is never interpreted as an unstyled item.
    pub fn styled_item_ids(&mut self, item_id: u32) -> Result<&[u32]> {
        if self.content.len() <= 256 * 1024 * 1024 {
            self.build_index();
        }
        // A delivered table can have correct spans for a different source but
        // already-populated inverse caches. Coherent decoders use their actual
        // immutable source owner; legacy columnar sharing keeps its precondition.
        let cache = match (self.source_bundle.as_ref(), self.entity_index.as_ref()) {
            (Some(source), Some(crate::columnar_index::EntityIndexStore::Columnar(_))) => {
                &source.styled_items
            }
            (_, Some(crate::columnar_index::EntityIndexStore::Columnar(index))) => {
                &index.styled_item_index
            }
            // Preserve the existing decoder-local hash/dense cache domain and
            // refusal attribution rather than silently hoisting it model-wide.
            _ => &self.styled_item_index,
        };
        // The shared indexes hold what the file says, for every decoder of it.
        let cache = if self.has_injected_overrides() { &self.styled_item_index } else { cache };
        match cache.get_or_init(|| self.build_styled_item_index(MAX_EDGES)) {
            Ok(index) => Ok(index.get(&item_id).map(Vec::as_slice).unwrap_or(&[])),
            Err(message) => Err(Error::parse(0, message.clone())),
        }
    }

    fn build_styled_item_index(
        &self,
        max_edges: usize,
    ) -> std::result::Result<FxHashMap<u32, Vec<u32>>, String> {
        if self.content.len() > 256 * 1024 * 1024 {
            return Err("StyledItem inverse lookup source-byte budget exceeded".into());
        }
        let mut index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        let mut scanner = EntityScanner::new(self.content);
        let mut edges = 0usize;
        let mut seen_ids = FxHashSet::default();
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            // The scanner hands back the RAW keyword slice, and 10303-21
            // keywords are case-insensitive: `IfcStyledItem(` is the same
            // record, and a case-sensitive test here built an EMPTY index
            // from such a file, so every item read as unstyled, which is the
            // one answer this module's contract says it must never give.
            // Same rule as the `IFCPROJECT` scans in `decoder.rs` (#4497)
            // and `EntityScanner::find_by_type`.
            let edited = self.indexed_edited_record(id, start, end);
            let is_styled = match edited {
                Some(entity) => entity.ifc_type == IfcType::IfcStyledItem,
                None => type_name.eq_ignore_ascii_case("IFCSTYLEDITEM"),
            };
            if !is_styled {
                continue;
            }
            if edited.is_none() && end - start > 16 * 1024 {
                return Err("StyledItem record-byte budget exceeded".into());
            }
            if self
                .entity_index
                .as_ref()
                .and_then(|index| index.lookup(id))
                != Some((start, end))
            {
                return Err("StyledItem inverse lookup overwritten entity id".into());
            }
            if !seen_ids.insert(id) {
                return Err("StyledItem inverse lookup duplicate entity id".into());
            }
            charge_edge(&mut edges, max_edges)?;
            if let Some(styled) = edited {
                add_style(&mut index, id, styled)?;
                continue;
            }
            // Lossless whatever this decoder's mode: the index is shared by
            // every decoder of the source, so a strict builder refusing an
            // unrepresentable REAL elsewhere in the record (`Name`) cached
            // that failure for lossless readers too, and counted a refusal
            // later strict readers never replayed. Only `Item` is read here;
            // the style itself is admitted where it is decoded.
            let (styled_id, ifc_type, tokens) = self
                .parse_at(start, end, "styled_item_ids")
                .map_err(|e| e.to_string())?;
            let (styled, _) = Self::admit_tokens(false, &self.refused_records, styled_id, ifc_type, &tokens)
                .map_err(|e| e.to_string())?;
            add_style(&mut index, id, &styled)?;
        }
        if scanner.skipped_oversized_ids() > 0 || scanner.malformed_record_start().is_some() {
            return Err("StyledItem inverse lookup encountered malformed source records".into());
        }
        for (id, added) in self.indexed_added_entities() {
            if added.ifc_type == IfcType::IfcStyledItem {
                charge_edge(&mut edges, max_edges)?;
                add_style(&mut index, id, added)?;
            }
        }
        Ok(index)
    }
}

fn charge_edge(edges: &mut usize, max_edges: usize) -> std::result::Result<(), String> {
    *edges += 1;
    if *edges > max_edges {
        return Err("StyledItem inverse lookup edge budget exceeded".into());
    }
    Ok(())
}

/// Enter styled item `id` under the item it styles, if it names one.
fn add_style(
    index: &mut FxHashMap<u32, Vec<u32>>,
    id: u32,
    styled: &DecodedEntity,
) -> std::result::Result<(), String> {
    let Some(item) = styled.attr(crate::slot::IfcStyledItem::ITEM) else {
        return Err("StyledItem missing Item".into());
    };
    if item.is_null() {
        return Ok(());
    }
    let item_id = item
        .as_entity_ref()
        .ok_or("StyledItem has invalid Item reference")?;
    let ids = index.entry(item_id).or_default();
    if ids.len() >= 64 {
        return Err("StyledItem inverse lookup per-item budget exceeded".into());
    }
    ids.push(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{ColumnarEntityIndex, EntityDecoder};
    use std::sync::Arc;

    #[test]
    fn styled_lookup_4406_survives_decoder_recreation_and_source_replacement() {
        let source = "#1=IFCSTYLEDITEM(#10,(#20),$);#2=IFCSTYLEDITEM(#11,(#21),$);";
        let index = Arc::new(ColumnarEntityIndex::from_scan(source.as_bytes()).unwrap());
        let mut first = EntityDecoder::with_arc_columnar_index(source, index.clone());
        let ids = first.styled_item_ids(10).unwrap();
        assert_eq!(ids, &[1]);
        let pointer = ids.as_ptr();
        drop(first);
        let mut second = EntityDecoder::with_arc_columnar_index(source, index);
        assert_eq!(
            second.styled_item_ids(10).unwrap().as_ptr(),
            pointer,
            "source-owned lookup storage is reused across jobs"
        );
        assert_eq!(second.styled_item_ids(11).unwrap(), &[2]);
        assert!(second.styled_item_ids(12).unwrap().is_empty());
        let replacement = "#3=IFCSTYLEDITEM(#10,(#22),$);";
        let replacement_index = Arc::new(ColumnarEntityIndex::from_scan(replacement.as_bytes()).unwrap());
        let mut replaced = EntityDecoder::with_arc_columnar_index(replacement, replacement_index);
        assert_eq!(replaced.styled_item_ids(10).unwrap(), &[3]);
    }

    #[test]
    fn styled_lookup_4406_budget_is_cached_failure_not_empty_style() {
        let source = (1..=65)
            .map(|id| format!("#{id}=IFCSTYLEDITEM(#100,(#200),$);"))
            .collect::<String>();
        let index = Arc::new(ColumnarEntityIndex::from_scan(source.as_bytes()).unwrap());
        for _ in 0..2 {
            let mut decoder = EntityDecoder::with_arc_columnar_index(&source, index.clone());
            assert!(decoder
                .styled_item_ids(100)
                .unwrap_err()
                .to_string()
                .contains("per-item budget"));
            assert!(
                decoder.styled_item_ids(101).is_err(),
                "failed index must never report unstyled success"
            );
        }
    }

    /// The limits hold for the styled items the edited model has: an added one
    /// counts, and the size of a replaced record does not.
    #[test]
    fn styled_lookup_limits_count_the_edited_styled_items() {
        let decode = |record: &str, id| Arc::new(EntityDecoder::new(record).decode_by_id(id).unwrap());
        let source = "#1=IFCSTYLEDITEM(#10,(#20),$);#2=IFCSTYLEDITEM(#11,(#20),$);";
        let mut decoder = EntityDecoder::new(source);
        decoder.decode_by_id(1).unwrap(); // builds the index
        assert!(decoder.build_styled_item_index(2).is_ok());
        decoder.inject_shared_cache(&[(3, decode("#3=IFCSTYLEDITEM(#12,(#20),$);", 3))].into_iter().collect());
        assert!(decoder.build_styled_item_index(2).unwrap_err().contains("edge budget"));
        assert!(decoder.build_styled_item_index(3).is_ok());

        let long = format!("#1=IFCSTYLEDITEM(#10,(#20),'{}');", "x".repeat(16 * 1024));
        let mut decoder = EntityDecoder::new(&long);
        assert!(decoder.styled_item_ids(10).unwrap_err().to_string().contains("record-byte budget"));
        decoder.inject_shared_cache(&[(1, decode("#1=IFCSTYLEDITEM(#10,(#20),$);", 1))].into_iter().collect());
        assert_eq!(decoder.styled_item_ids(10).unwrap(), &[1]);
    }

    #[test]
    fn styled_lookup_4406_duplicate_ids_never_alias_another_attachment() {
        let source = "#1=IFCSTYLEDITEM(#10,(#20),$);#1=IFCSTYLEDITEM(#11,(#21),$);";
        let index = Arc::new(ColumnarEntityIndex::from_scan(source.as_bytes()).unwrap());
        let mut decoder = EntityDecoder::with_arc_columnar_index(source, index);
        for item in [10, 11] {
            assert!(decoder
                .styled_item_ids(item)
                .unwrap_err()
                .to_string()
                .contains("entity id"));
        }
    }

    /// ISO 10303-21 keywords are case-insensitive, and the scanner hands back
    /// the raw slice. A case-sensitive `!= "IFCSTYLEDITEM"` skipped every
    /// record of a lower- or mixed-case file, so the index came back EMPTY and
    /// `styled_item_ids` reported every item unstyled: a success, not the
    /// refusal the module header promises. The uppercase file is the control.
    /// Regression for #4577.
    #[test]
    fn styled_lookup_keyword_case_is_not_significant() {
        for keyword in ["IfcStyledItem", "ifcstyleditem", "IFCSTYLEDITEM"] {
            let source = format!("#1={keyword}(#10,(#20),$);#2={keyword}(#11,(#21),$);");
            let index = Arc::new(ColumnarEntityIndex::from_scan(source.as_bytes()).unwrap());
            let mut decoder = EntityDecoder::with_arc_columnar_index(&source, index);
            assert_eq!(decoder.styled_item_ids(10).unwrap(), &[1], "keyword {keyword}");
            assert_eq!(decoder.styled_item_ids(11).unwrap(), &[2], "keyword {keyword}");
            assert!(decoder.styled_item_ids(12).unwrap().is_empty(), "keyword {keyword}");
        }
    }

    /// The source-shared index must not depend on which decoder builds it.
    /// A strict decoder refused `#2` for its unrepresentable `Name` and cached
    /// that refusal as the index for every later decoder, lossless ones
    /// included; a lossless builder first gave strict decoders the index (#14048).
    #[test]
    fn styled_lookup_is_the_same_whichever_mode_builds_the_shared_index() {
        let source = "#1=IFCSTYLEDITEM(#10,(#20),$);#2=IFCSTYLEDITEM(#11,(#21),1.E400);";
        for strict_first in [true, false] {
            let index = Arc::new(ColumnarEntityIndex::from_scan(source.as_bytes()).unwrap());
            let strict = || EntityDecoder::with_arc_columnar_index(source, index.clone()).with_strict_reals();
            let lossless = || EntityDecoder::with_arc_columnar_index(source, index.clone());
            let (mut first, mut second) = if strict_first { (strict(), lossless()) } else { (lossless(), strict()) };
            for decoder in [&mut first, &mut second] {
                assert_eq!(decoder.styled_item_ids(11).unwrap(), &[2], "strict first: {strict_first}");
                assert_eq!(decoder.styled_item_ids(10).unwrap(), &[1], "strict first: {strict_first}");
                assert_eq!(decoder.refused_records(), 0, "the lookup admits nothing");
            }
            // The style record itself is still refused where it is decoded.
            let mut strict = strict();
            assert!(matches!(strict.decode_by_id(2), Err(crate::Error::UnrepresentableReal(2))));
            assert_eq!(strict.refused_records(), 1);
        }
    }

    #[test]
    fn styled_lookup_4406_overwritten_by_different_entity_type_refuses() {
        let source = "#1=IFCSTYLEDITEM(#10,(#20),$);#1=IFCCOLOURRGB($,0.2,0.6,0.8);";
        let mut decoder = EntityDecoder::new(source);
        assert!(decoder
            .styled_item_ids(10)
            .unwrap_err()
            .to_string()
            .contains("overwritten entity id"));
    }
}
