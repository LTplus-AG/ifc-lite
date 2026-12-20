// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::output_cap_types::SymbolicTruncationReason;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::collections::HashMap;

use super::fill::extract_annotation_fill_area;
use super::item_walk::{extract_symbolic_item_at, ItemWalk};
use super::items_curves::{
    extract_conic, extract_indexed_poly_curve, extract_polyline, CurveContext,
};
use super::text::extract_text_literal;
use super::transform::{
    compose_transforms, parse_axis2_placement_2d, resolve_mapping_target, Transform2D,
};
use super::trimmed_curve::extract_trimmed_curve;

// ────────────────────────────────────────────────────────────────────────────
// Item dispatch. One function per IFC representation-item type; recursive
// for set + mapped-item containers.
// ────────────────────────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub(super) fn extract_symbolic_item_inner(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    express_id: u32,
    ifc_type: &str,
    rep_identifier: &str,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    styled_items: &HashMap<u32, Vec<u32>>,
    out: &mut SymbolicAccumulator,
    depth: u32,
    walk: &mut ItemWalk,
) {
    match item.ifc_type {
        IfcType::IfcGeometricSet | IfcType::IfcGeometricCurveSet => {
            if let Some(elements_attr) = item.get(slot::IfcGeometricSet::ELEMENTS.index()) {
                if let Ok(elements) = decoder.resolve_ref_list(elements_attr) {
                    for element in elements {
                        extract_symbolic_item_at(
                            &element, decoder, express_id, ifc_type, rep_identifier,
                            unit_scale, transform, rebase, styled_items, out, depth + 1, walk,
                        );
                    }
                }
            }
        }
        IfcType::IfcMappedItem => {
            let Some(source_id) = item.get_ref(slot::IfcMappedItem::MAPPING_SOURCE.index()) else {
                return;
            };
            let Ok(rep_map) = decoder.decode_by_id(source_id) else { return };
            let composed_transform = resolve_mapped_item_transform(
                item, &rep_map, decoder, unit_scale, transform, out,
            );
            // Everything that can fail is resolved BEFORE the node goes on
            // the path, so there is no early return between enter and exit --
            // a leaked id would silently skip every later occurrence of this
            // representation for the rest of the walk.
            let Some(mapped_rep_id) =
                rep_map.get_ref(slot::IfcRepresentationMap::MAPPED_REPRESENTATION.index())
            else {
                return;
            };
            let Ok(mapped_rep) = decoder.decode_by_id(mapped_rep_id) else { return };
            let Some(items_attr) = mapped_rep.get(slot::IfcRepresentation::ITEMS.index()) else {
                return;
            };
            let Ok(items) = decoder.resolve_ref_list(items_attr) else { return };
            // The representation itself is a node on the path: this chain
            // re-enters the walk through something that is not an item, so the
            // item ids alone cannot see the cycle it closes.
            if !walk.enter_node(mapped_rep_id) {
                out.note_item_bound(SymbolicTruncationReason::ItemCycle);
                return;
            }
            for sub_item in items {
                extract_symbolic_item_at(
                    &sub_item, decoder, express_id, ifc_type, rep_identifier, unit_scale,
                    &composed_transform, rebase, styled_items, out, depth + 1, walk,
                );
            }
            walk.exit_node(mapped_rep_id);
        }
        IfcType::IfcPolyline => {
            let ctx = CurveContext { express_id, ifc_type, rep_identifier, unit_scale, transform, rebase };
            extract_polyline(item, decoder, &ctx, out);
        }
        IfcType::IfcIndexedPolyCurve => {
            let ctx = CurveContext { express_id, ifc_type, rep_identifier, unit_scale, transform, rebase };
            extract_indexed_poly_curve(item, decoder, &ctx, out);
        }
        IfcType::IfcCircle | IfcType::IfcEllipse => {
            let ctx = CurveContext { express_id, ifc_type, rep_identifier, unit_scale, transform, rebase };
            extract_conic(item, decoder, &ctx, out);
        }
        IfcType::IfcTrimmedCurve => extract_trimmed_curve(
            item, decoder, express_id, ifc_type, rep_identifier, unit_scale, transform, rebase, out,
        ),
        IfcType::IfcCompositeCurve => {
            if let Some(segments_attr) = item.get(slot::IfcCompositeCurve::SEGMENTS.index()) {
                if let Ok(segments) = decoder.resolve_ref_list(segments_attr) {
                    for segment in segments {
                        if let Some(curve_ref) =
                            segment.get_ref(slot::IfcCompositeCurveSegment::PARENT_CURVE.index())
                        {
                            if let Ok(parent_curve) = decoder.decode_by_id(curve_ref) {
                                extract_symbolic_item_at(
                                    &parent_curve, decoder, express_id, ifc_type, rep_identifier,
                                    unit_scale, transform, rebase, styled_items, out, depth + 1, walk,
                                );
                            }
                        }
                    }
                }
            }
        }
        IfcType::IfcLine => {
            // Infinite — no sensible 2D segment to emit.
        }
        IfcType::IfcTextLiteral | IfcType::IfcTextLiteralWithExtent => extract_text_literal(
            item, decoder, express_id, ifc_type, rep_identifier, unit_scale, transform, rebase,
            styled_items, out,
        ),
        IfcType::IfcAnnotationFillArea => extract_annotation_fill_area(
            item, decoder, express_id, ifc_type, rep_identifier, unit_scale, transform, rebase,
            styled_items, out, walk.direct_item_id.filter(|id| depth == 0 && *id == item.id),
        ),
        _ => {
            // Unknown / unsupported curve type — skip silently.
        }
    }
}

fn resolve_mapped_item_transform(
    item: &DecodedEntity,
    rep_map: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    out: &mut SymbolicAccumulator,
) -> Transform2D {
    let mapping_origin_transform = resolve_mapping_origin(rep_map, decoder, unit_scale);
    // MappingTarget (item attr 1) is likewise MANDATORY on
    // IfcMappedItem — same failure/absence treatment as above.
    let mapping_target_transform = match item.get_ref(slot::IfcMappedItem::MAPPING_TARGET.index()) {
        Some(target_ref) => match decoder.decode_by_id(target_ref) {
            Ok(target)
                if matches!(
                    target.ifc_type,
                    IfcType::IfcCartesianTransformationOperator
                        | IfcType::IfcCartesianTransformationOperator2D
                        | IfcType::IfcCartesianTransformationOperator2DnonUniform
                        | IfcType::IfcCartesianTransformationOperator3D
                        | IfcType::IfcCartesianTransformationOperator3DnonUniform
                ) =>
            {
                resolve_mapping_target(item, decoder, out.mapping_router(unit_scale))
            }
            Ok(_) => Transform2D::unresolved(), // wrong type (#2355)
            Err(e) => Transform2D::undecodable(&e), // refused (#7678), or dangling (#2256)
        },
        None => Transform2D::unresolved(), // mandatory attr absent (#2256)
    };
    let origin_with_target =
        compose_transforms(&mapping_target_transform, &mapping_origin_transform);
    compose_transforms(transform, &origin_with_target)
}

/// `IfcRepresentationMap.MappingOrigin` as a transform. Shared by the
/// `IfcMappedItem` walk and the type-level symbol fallback (#8233) so both
/// read the origin identically.
///
/// MappingOrigin (attr 0) is MANDATORY on IfcRepresentationMap (unlike
/// ObjectPlacement's optional PlacementRelTo): a dangling ref or an
/// absent/null attribute is malformed data, not a legitimate zero, so both
/// become `unresolved()` (#2256).
pub(super) fn resolve_mapping_origin(
    rep_map: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
) -> Transform2D {
    match rep_map.get_ref(slot::IfcRepresentationMap::MAPPING_ORIGIN.index()) {
        Some(origin_id) => match decoder.decode_by_id(origin_id) {
            Ok(origin)
                if origin.ifc_type == IfcType::IfcAxis2Placement2D
                    || origin.ifc_type == IfcType::IfcAxis2Placement3D =>
            {
                parse_axis2_placement_2d(&origin, decoder, unit_scale)
            }
            Ok(_) => Transform2D::unresolved(), // wrong type (#2355)
            Err(e) => Transform2D::undecodable(&e), // refused (#7678), or dangling (#2256)
        },
        None => Transform2D::unresolved(), // mandatory attr absent (#2256)
    }
}
