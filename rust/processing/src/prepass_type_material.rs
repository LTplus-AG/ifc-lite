// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The pre-pass material-chain stage (#407) and its type-associated material
//! fallback (split from `prepass.rs` and `prepass_styled.rs`): an
//! `IfcRelAssociatesMaterial` may target an `IfcTypeObject` (e.g.
//! `IfcWallType`) rather than an occurrence directly — authoring tools
//! commonly attach material at the type. The stage's direct-
//! association loop already records that in `element_to_material` under the
//! TYPE's own express id (it's just another entry in `RelatedObjects`); this
//! pass gives every occurrence of that type the same material, UNLESS the
//! occurrence already has its own (occurrence overrides type — the same
//! precedence `resolveAllMaterialDefIds` uses on the TS side).

use ifc_lite_core::{slot, EntityDecoder};
use rustc_hash::FxHashMap;

use crate::prepass::Span;

/// Walk `defines_by_type` spans (`IFCRELDEFINESBYTYPE`) and, for every
/// occurrence whose type already has a resolved material, install that
/// material UNLESS the occurrence already has one of its own.
pub(crate) fn propagate_type_material(
    defines_by_type: &[Span],
    decoder: &mut EntityDecoder,
    element_to_material: &mut FxHashMap<u32, u32>,
) {
    if element_to_material.is_empty() {
        for &(id, start, end) in defines_by_type {
            decoder.check_span_refusal(id, start, end);
        }
        return;
    }
    for &(id, start, end) in defines_by_type {
        let Ok(entity) = decoder.decode_at_with_id(id, start, end) else {
            continue;
        };
        // IfcRelDefinesByType: RelatedObjects (attr 4), RelatingType (attr 5).
        let Some(type_id) = entity.get_ref(slot::IfcRelDefinesByType::RELATING_TYPE.index()) else {
            continue;
        };
        let Some(&type_material) = element_to_material.get(&type_id) else {
            continue;
        };
        let Some(occurrences) = entity.get_refs(slot::IfcRelDefinesByType::RELATED_OBJECTS.index())
        else {
            continue;
        };
        for occurrence_id in occurrences {
            element_to_material.entry(occurrence_id).or_insert(type_material);
        }
    }
}

/// Material-chain prepass stage (#407). Native consumers only read
/// `element_material_colors`, which is always empty unless orphan styled items,
/// material definition representations, and material associations are all
/// present; when skipped, zero-allocation refusal checks keep
/// `refused_record_ids()` identical on malformed records.
pub(crate) fn resolve_material_chain_stage(
    spans: &crate::prepass::PrepassSpans,
    decoder: &mut EntityDecoder,
    require_orphan_styles: bool,
    out: &mut crate::prepass::ResolvedPrepass,
) {
    let run_materials = !require_orphan_styles
        || (!out.orphan_styled_items.is_empty()
            && !spans.material_def_reprs.is_empty()
            && !spans.rel_associates_material.is_empty());
    if !run_materials {
        for &(id, start, end) in spans
            .material_def_reprs
            .iter()
            .chain(&spans.rel_associates_material)
            .chain(&spans.defines_by_type)
        {
            decoder.check_span_refusal(id, start, end);
        }
        return;
    }
    for &(id, start, end) in &spans.material_def_reprs {
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let Some(material_id) = entity.get_ref(
                slot::IfcMaterialDefinitionRepresentation::REPRESENTED_MATERIAL.index(),
            ) {
                if let Some(reprs) = entity.get_refs(
                    slot::IfcMaterialDefinitionRepresentation::REPRESENTATIONS.index(),
                ) {
                    out.material_def_reprs
                        .entry(material_id)
                        .or_default()
                        .extend(reprs);
                }
            }
        }
    }
    for &(id, start, end) in &spans.rel_associates_material {
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let Some(material_select_id) =
                entity.get_ref(slot::IfcRelAssociatesMaterial::RELATING_MATERIAL.index())
            {
                if let Some(related) =
                    entity.get_refs(slot::IfcRelAssociatesMaterial::RELATED_OBJECTS.index())
                {
                    for element_id in related {
                        out.element_to_material.insert(element_id, material_select_id);
                    }
                }
            }
        }
    }
    propagate_type_material(
        &spans.defines_by_type,
        decoder,
        &mut out.element_to_material,
    );
    out.element_material_colors = crate::style::build_element_material_colors(
        &out.material_def_reprs,
        &out.orphan_styled_items,
        &out.element_to_material,
        decoder,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::prepass::{resolve_prepass, PrepassSpans, ResolveOptions};
    use ifc_lite_core::EntityScanner;

    /// A type-object `IfcRelAssociatesMaterial` (e.g. IfcWallType →
    /// Concrete) applies to every occurrence of that type via
    /// `IfcRelDefinesByType`, UNLESS the occurrence carries its own
    /// `IfcRelAssociatesMaterial` (occurrence overrides type). Before this
    /// fix `element_to_material` was built only from the direct
    /// `IfcRelAssociatesMaterial` loop, which records the association under
    /// the TYPE's own express id — never propagated to its occurrences, so
    /// a type-only-styled model rendered every such occurrence in the
    /// default type colour.
    #[test]
    fn resolve_prepass_falls_back_to_type_material_unless_occurrence_has_its_own() {
        const IFC: &[u8] = br#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2026-09-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCMATERIAL('Concrete',$,$);
#11=IFCMATERIAL('Steel',$,$);
#20=IFCWALLTYPE('t',$,'WT',$,$,$,$,$,$,$,$);
#21=IFCRELASSOCIATESMATERIAL('r1',$,$,$,(#20),#10);
#30=IFCWALL('w1',$,'TypeOnly',$,$,$,$,$,$);
#31=IFCRELDEFINESBYTYPE('d1',$,$,$,(#30),#20);
#40=IFCWALL('w2',$,'Overridden',$,$,$,$,$,$);
#41=IFCRELASSOCIATESMATERIAL('r2',$,$,$,(#40),#11);
#42=IFCRELDEFINESBYTYPE('d2',$,$,$,(#40),#20);
#50=IFCWALL('w3',$,'InstanceOnly',$,$,$,$,$,$);
#51=IFCRELASSOCIATESMATERIAL('r3',$,$,$,(#50),#11);
ENDSEC;
END-ISO-10303-21;
"#;
        let mut spans = PrepassSpans::default();
        let mut scanner = EntityScanner::new(IFC);
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            spans.stash(type_name, id, start, end);
        }

        let mut decoder = EntityDecoder::new(IFC);
        let resolved = resolve_prepass(&spans, &mut decoder, ResolveOptions::default());

        // RED (pre-fix): w1 (#30) had no entry at all — its type's material
        // was recorded under #20, never reached the occurrence.
        assert_eq!(
            resolved.element_to_material.get(&30),
            Some(&10),
            "occurrence with only a type-level material association must inherit it"
        );
        // Occurrence overrides type: w2 (#40) keeps its OWN material (#11 =
        // Steel), not the type's (#10 = Concrete) and not both.
        assert_eq!(
            resolved.element_to_material.get(&40),
            Some(&11),
            "an occurrence's own material association must win over its type's"
        );
        // Control: an instance-only association (no type in play) is
        // unaffected by the type-fallback pass.
        assert_eq!(resolved.element_to_material.get(&50), Some(&11));
    }
}
