// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-item body-representation dispatch for [`WalkState`].

use ifc_lite_core::{slot, IfcType, MAX_MAPPED_ITEM_DEPTH};
use ifc_lite_geometry::analytic::{
    extract_analytic_extrusion, extract_swept_disk, AnalyticStatus,
};
use nalgebra::Matrix4;

use super::super::definitions::{
    source_matrix, SweptDiskDefinition, SweptDiskInstance, SweptDiskSourceContext,
};
use super::super::extrusion_definitions::{profile_segment_count, ExtrusionDefinition};
use super::super::mapped::resolve_mapped_item;
use super::super::operands::{is_boolean_operand, is_csg_select};
use super::super::transform::materialize_disk;
use super::super::{SweptDiskOccurrence, MAX_VISITED_ITEMS};
use super::{ProductWalk, WalkItem, WalkState, MAX_CACHED_SEGMENTS};

/// Projects can share one solid, whose source key names the length unit but not
/// the plane angle. When it reads differently in the two, the published source
/// is not that of this occurrence (#14634).
const OTHER_ANGLE_UNIT: &str =
    "source is shared with a project in another plane-angle unit, in which it has another shape";

fn source_context(node: &WalkItem) -> SweptDiskSourceContext {
    if node.map_path.is_empty() {
        SweptDiskSourceContext::Direct {
            representation_id: node.representation_id,
        }
    } else {
        SweptDiskSourceContext::Mapped {
            representation_map_path: node.map_path.clone(),
        }
    }
}

impl<'a> WalkState<'a> {
    pub(super) fn visit_item(
        &mut self,
        product: &mut ProductWalk,
        node: WalkItem,
        ancestors: Vec<u32>,
    ) {
        match node.item.ifc_type {
            IfcType::IfcSweptDiskSolid
                if self.collect_descriptions || self.definitions.is_some() =>
            {
                self.visit_swept_disk(product, node);
            }
            IfcType::IfcExtrudedAreaSolid | IfcType::IfcExtrudedAreaSolidTapered
                if self.extrusions.is_some() =>
            {
                self.visit_extrusion(product, node);
            }
            IfcType::IfcMappedItem => self.visit_mapped_item(product, node, ancestors),
            IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult => {
                self.visit_boolean_result(product, &node, &ancestors);
            }
            IfcType::IfcCsgSolid => self.visit_csg_solid(product, node, ancestors),
            _ => {}
        }
    }

    fn visit_swept_disk(&mut self, product: &mut ProductWalk, node: WalkItem) {
        let item_id = node.item.id;
        let raw = if let Some(disk) = self.cache.get(&item_id) {
            Ok(disk.clone())
        } else {
            extract_swept_disk(&node.item, &mut self.decoder).inspect(|disk| {
                if self.cache.len() < MAX_VISITED_ITEMS
                    && disk.segments.len()
                        <= MAX_CACHED_SEGMENTS.saturating_sub(self.cached_segments)
                {
                    self.cached_segments += disk.segments.len();
                    self.cache.insert(item_id, disk.clone());
                }
            })
        };
        let mut disk = match raw {
            Ok(disk) => disk,
            Err(error) => {
                self.result.diagnostics.push(format!(
                    "product #{}, solid #{item_id}: {error}",
                    product.id
                ));
                product.failed = true;
                return;
            }
        };
        // A mapped representation can reuse the same bounded
        // directrix many times. Bound the aggregate output too.
        if disk.segments.len() > MAX_VISITED_ITEMS - product.emitted_segments {
            self.result.diagnostics.push(format!(
                "product #{}: directrix output exceeds work budget",
                product.id
            ));
            product.failed = true;
            return;
        }
        product.emitted_segments += disk.segments.len();
        // Sources keep raw file units, so capture one before materialising.
        let source = self.definitions.as_ref().map(|view| {
            let key = view.key(self.unit_scale, source_context(&node), item_id);
            // A key committed by an earlier product is never published again.
            let same = match self.known_sources.get(&key) {
                Some(&known) => !self.mixed_angles || view.sources[known].reads_as(&disk),
                None => {
                    product
                        .pending_sources
                        .entry(key.clone())
                        .or_insert_with(|| SweptDiskDefinition::from_disk(key.clone(), &disk));
                    true
                }
            };
            (key, same)
        });
        if let Err(reason) = materialize_disk(&mut disk, &node.transform, self.unit_scale) {
            self.result.diagnostics.push(format!(
                "product #{}, solid #{item_id}: {reason}",
                product.id
            ));
            product.failed = true;
            return;
        }
        if let Some((key, same)) = source {
            let world_from_source = source_matrix(&node.transform, self.unit_scale).filter(|_| same);
            // An instance without a matrix stays unsupported even where the
            // flattened world description is complete.
            let status = if !same {
                AnalyticStatus::Unsupported(OTHER_ANGLE_UNIT.into())
            } else if world_from_source.is_none() {
                AnalyticStatus::Unsupported(
                    "occurrence transform has non-finite coordinates".into(),
                )
            } else {
                disk.status.clone()
            };
            product.pending_instances.push(SweptDiskInstance {
                ordinal: product.descriptions.len(),
                source: key,
                product_id: product.id,
                solid_id: item_id,
                mapping_path: node.path.clone(),
                source_modified: node.source_modified,
                world_from_source,
                status,
            });
        }
        product.descriptions.push(SweptDiskOccurrence {
            solid_id: item_id,
            directrix_id: disk.directrix_id,
            mapping_path: node.path,
            source_modified: node.source_modified,
            radius: disk.radius,
            inner_radius: disk.inner_radius,
            directrix: disk.segments,
            status: disk.status,
        });
    }

    fn visit_extrusion(&mut self, product: &mut ProductWalk, node: WalkItem) {
        let item_id = node.item.id;
        let (raw, segments) = if let Some(source) = self.extrusion_cache.get(&item_id) {
            (source.clone(), profile_segment_count(source))
        } else {
            let source = extract_analytic_extrusion(&node.item, &mut self.decoder);
            let segments = profile_segment_count(&source);
            if self.extrusion_cache.len() < MAX_VISITED_ITEMS
                && segments <= MAX_CACHED_SEGMENTS.saturating_sub(self.cached_profile_segments)
            {
                self.cached_profile_segments += segments;
                self.extrusion_cache.insert(item_id, source.clone());
            }
            (source, segments)
        };
        if segments > MAX_VISITED_ITEMS.saturating_sub(product.emitted_profile_segments) {
            self.result.diagnostics.push(format!(
                "product #{}: extrusion profile output exceeds work budget",
                product.id
            ));
            product.failed = true;
            return;
        }
        product.emitted_profile_segments += segments;
        let view = self
            .extrusions
            .as_ref()
            .expect("extrusion collection requested");
        let key = view.key(self.unit_scale, source_context(&node), item_id);
        // A key committed by an earlier product is never published again.
        let same = match self.known_extrusions.get(&key) {
            Some(&known) => !self.mixed_angles || view.sources[known].source == raw,
            None => {
                product
                    .pending_extrusion_sources
                    .entry(key.clone())
                    .or_insert_with(|| ExtrusionDefinition::from_source(key.clone(), &raw));
                true
            }
        };
        let world_from_source = source_matrix(&node.transform, self.unit_scale).filter(|_| same);
        let status = match world_from_source {
            None if !same => AnalyticStatus::Unsupported(OTHER_ANGLE_UNIT.into()),
            None => AnalyticStatus::Unsupported(
                "occurrence transform has non-finite coordinates".into(),
            ),
            Some(matrix)
                if {
                    let determinant = Matrix4::from_column_slice(&matrix)
                        .fixed_view::<3, 3>(0, 0)
                        .determinant();
                    !determinant.is_finite() || determinant == 0.0
                } =>
            {
                AnalyticStatus::Unsupported(
                    "occurrence transform has singular or non-finite linear part".into(),
                )
            }
            Some(_) => raw.status.clone(),
        };
        product.pending_extrusion_instances.push(SweptDiskInstance {
            ordinal: product.pending_extrusion_instances.len(),
            source: key,
            product_id: product.id,
            solid_id: item_id,
            mapping_path: node.path,
            source_modified: node.source_modified,
            world_from_source,
            status,
        });
    }

    fn visit_mapped_item(
        &mut self,
        product: &mut ProductWalk,
        node: WalkItem,
        ancestors: Vec<u32>,
    ) {
        let item_id = node.item.id;
        if node.path.len() >= MAX_MAPPED_ITEM_DEPTH as usize {
            self.result.diagnostics.push(format!(
                "product #{}: mapped item #{item_id} exceeded maximum nesting depth",
                product.id
            ));
            product.failed = true;
            return;
        }
        match resolve_mapped_item(
            &node.item,
            self.router,
            &mut self.decoder,
            self.mapped_sources,
        ) {
            Ok(mapped) => {
                let transform = mapped
                    .transform
                    .map_or(node.transform, |m| node.transform * Matrix4::from_column_slice(&m));
                let mut path = node.path;
                path.push(item_id);
                let mut map_path = node.map_path;
                map_path.push(mapped.representation_map_id);
                if product.stack.len().saturating_add(mapped.items.len()) > MAX_VISITED_ITEMS {
                    self.result.diagnostics.push(format!(
                        "product #{}: mapped item #{item_id} exceeds work budget",
                        product.id
                    ));
                    product.failed = true;
                    return;
                }
                product
                    .stack
                    .extend(mapped.items.iter().rev().cloned().map(|item| WalkItem {
                        item,
                        transform,
                        path: path.clone(),
                        map_path: map_path.clone(),
                        representation_id: node.representation_id,
                        ancestors: ancestors.clone(),
                        source_modified: node.source_modified,
                    }));
            }
            Err(reason) => {
                self.result.diagnostics.push(format!(
                    "product #{}: mapped item #{item_id}: {reason}",
                    product.id
                ));
                product.failed = true;
            }
        }
    }

    fn visit_boolean_result(
        &mut self,
        product: &mut ProductWalk,
        node: &WalkItem,
        ancestors: &[u32],
    ) {
        for (slot, name) in [
            (slot::IfcBooleanResult::SECOND_OPERAND, "SecondOperand"),
            (slot::IfcBooleanResult::FIRST_OPERAND, "FirstOperand"),
        ] {
            let Some(operand_id) = node.item.ref_at(slot) else {
                self.result.diagnostics.push(format!(
                    "product #{}: boolean item #{} has missing or invalid {name}",
                    product.id, node.item.id
                ));
                product.failed = true;
                return;
            };
            match self.decoder.decode_by_id(operand_id) {
                Ok(operand) if is_boolean_operand(&operand.ifc_type) => {
                    product.stack.push(WalkItem {
                        item: operand,
                        transform: node.transform,
                        path: node.path.clone(),
                        map_path: node.map_path.clone(),
                        representation_id: node.representation_id,
                        ancestors: ancestors.to_vec(),
                        source_modified: true,
                    });
                }
                Ok(operand) => {
                    self.result.diagnostics.push(format!(
                        "product #{}: boolean operand #{operand_id} has invalid IfcBooleanOperand type {}",
                        product.id,
                        operand.ifc_type.name()
                    ));
                    product.failed = true;
                    return;
                }
                Err(error) => {
                    self.result.diagnostics.push(format!(
                        "product #{}: boolean operand #{operand_id}: {error}",
                        product.id
                    ));
                    product.failed = true;
                    return;
                }
            }
        }
    }

    fn visit_csg_solid(
        &mut self,
        product: &mut ProductWalk,
        node: WalkItem,
        ancestors: Vec<u32>,
    ) {
        let item_id = node.item.id;
        let Some(root_id) = node.item.ref_at(slot::IfcCsgSolid::TREE_ROOT_EXPRESSION) else {
            self.result.diagnostics.push(format!(
                "product #{}: CSG solid #{item_id} has missing or invalid TreeRootExpression",
                product.id
            ));
            product.failed = true;
            return;
        };
        match self.decoder.decode_by_id(root_id) {
            Ok(root) if is_csg_select(&root.ifc_type) => product.stack.push(WalkItem {
                item: root,
                transform: node.transform,
                path: node.path,
                map_path: node.map_path,
                representation_id: node.representation_id,
                ancestors,
                source_modified: true,
            }),
            Ok(root) => {
                self.result.diagnostics.push(format!(
                    "product #{}: CSG root #{root_id} has invalid IfcCsgSelect type {}",
                    product.id,
                    root.ifc_type.name()
                ));
                product.failed = true;
            }
            Err(error) => {
                self.result.diagnostics.push(format!(
                    "product #{}: CSG root #{root_id}: {error}",
                    product.id
                ));
                product.failed = true;
            }
        }
    }
}
