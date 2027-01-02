// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The quick-metadata bootstrap's scan-time state (`Features::quick_metadata_bootstrap`).
//!
//! [`QuickCollector`] sees every record the scan loop reads, keeps the spatial
//! containers and the three kinds of spatial relationship, and turns them into
//! a [`QuickMetadataBootstrap`] once the unit scale is known. The tree-building
//! rules themselves live in `quick_metadata.rs`.

use super::entity_index::ProcessingIndex;
use super::quick_metadata::{
    build_quick_spatial_tree_node, is_quick_spatial_type_ci, rel_links, spatial_node_entry,
    QuickSpatialNodeEntry,
};
use crate::data_model::AggregateParents;
use crate::types::response::QuickMetadataBootstrap;
use ifc_lite_core::{keyword_eq, parser::StepRecord};
use rustc_hash::FxHashSet;
use std::collections::{HashMap, HashSet};

type RecordKey = (u32, usize);

/// Keep only the relevant (id, start) pairs, in file order. An id can be
/// reused across record kinds, even by a leaf the collector never sees.
/// Resolve against the completed index before assigning any role (#14203).
#[derive(Default)]
pub(super) struct QuickCollector {
    nodes: Vec<(u32, usize)>,
    aggregates: Vec<(u32, usize)>,
    nests: Vec<(u32, usize)>,
    containment: Vec<(u32, usize)>,
    references: Vec<(u32, usize)>,
    elements: Vec<(u32, usize)>,
}

impl QuickCollector {
    pub(super) fn observe(&mut self, id: u32, type_name: &str, start: usize) {
        if is_quick_spatial_type_ci(type_name) {
            self.nodes.push((id, start));
        } else if keyword_eq(type_name, "IFCRELAGGREGATES") {
            self.aggregates.push((id, start));
        } else if keyword_eq(type_name, "IFCRELNESTS") {
            self.nests.push((id, start));
        } else if keyword_eq(type_name, "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
            self.containment.push((id, start));
        } else if keyword_eq(type_name, "IFCRELREFERENCEDINSPATIALSTRUCTURE") {
            self.references.push((id, start));
        }
    }

    pub(super) fn note_element(&mut self, id: u32, start: usize) {
        self.elements.push((id, start));
    }

    pub(super) fn finish(
        self,
        content: &[u8],
        index: &ProcessingIndex,
        length_unit_scale_of: &dyn Fn(u32) -> Option<f64>,
        schema_version: &str,
        entity_count: usize,
    ) -> QuickMetadataBootstrap {
        let current = |(id, start)| {
            let (selected, end) = index.lookup(id)?;
            if selected != start { return None; }
            content.get(start..end)
        };
        let mut spatial_nodes: HashMap<_, _> = self.nodes.into_iter().filter_map(|key| {
            let record = StepRecord::parse(current(key)?)?;
            Some((key.0, spatial_node_entry(record, record.keyword()?, key.0)))
        }).collect();
        let quick_element_summaries: HashMap<_, _> = self.elements.into_iter().filter_map(|key| {
            let name = StepRecord::parse(current(key)?)?.keyword()?;
            Some((key.0, super::quick_metadata::element_placeholder(key.0, name)))
        }).collect();
        let links = |key| rel_links(current(key)?, 5, 4);
        let parts = |&key: &(u32, usize)| rel_links(current(key)?, 4, 5);
        let quick_containment_links = self.containment.into_iter().filter_map(links);
        let quick_referenced_links = self.references.into_iter().filter_map(links);
        // Keep the tree but never label a raw elevation as metres.
        for (&id, node) in &mut spatial_nodes {
            if let Some(scale) = length_unit_scale_of(id) {
                node.finish_elevation(scale);
            }
        }
        // `(parent, element)` rows already written: an element named twice
        // under one structure, by one link or by containment and reference
        // together, is one row and counts once in `element_count` (#14048).
        let mut element_rows: HashSet<(u32, u32)> = HashSet::new();
        // Elements a structure aggregates or nests directly, with the offset of
        // the link. They are its elements too unless something contains them or
        // they are part of another whole (#14614). A child missing from the
        // index or whose winning record has an unreadable head (e.g. a dropped
        // spatial container) is never turned into a placeholder element.
        let readable_element = |id: u32| {
            quick_element_summaries.contains_key(&id)
                || index
                    .lookup(id)
                    .and_then(|(s, e)| StepRecord::parse(content.get(s..e)?)?.keyword())
                    .is_some_and(|kw| !is_quick_spatial_type_ci(kw))
        };
        let mut aggregated: FxHashSet<u32> = FxHashSet::default();
        let mut aggregated_elements: Vec<(usize, u32, u32)> = Vec::new();
        for link in &self.nests {
            let Some((parent_id, child_ids)) = parts(link) else { continue };
            if spatial_nodes.contains_key(&parent_id) {
                for child_id in child_ids
                    .into_iter()
                    .filter(|&id| !spatial_nodes.contains_key(&id) && readable_element(id))
                {
                    aggregated.insert(child_id);
                    aggregated_elements.push((link.1, parent_id, child_id));
                }
            }
        }
        for link in &self.aggregates {
            let Some((parent_id, child_ids)) = parts(link) else { continue };
            let spatial_parent = spatial_nodes.contains_key(&parent_id);
            for child_id in child_ids {
                if !spatial_nodes.contains_key(&child_id) {
                    if spatial_parent && readable_element(child_id) {
                        aggregated.insert(child_id);
                        aggregated_elements.push((link.1, parent_id, child_id));
                    }
                    continue;
                }
                if !spatial_parent {
                    continue;
                }
                if let Some(parent) = spatial_nodes.get_mut(&parent_id) {
                    parent.children.push(child_id);
                }
                if let Some(child) = spatial_nodes.get_mut(&child_id) {
                    child.named_as_child = true;
                }
            }
        }
        for (parent_id, element_ids) in quick_containment_links {
            for child_id in &element_ids {
                aggregated.remove(child_id);
            }
            if !spatial_nodes.contains_key(&parent_id) {
                continue;
            }
            for child_id in element_ids {
                // A spatial element (IfcSpace / IfcSpatialZone) attached to a
                // storey via IfcRelContainedInSpatialStructure — what Revit
                // Family + Dynamo emits instead of IfcRelAggregates — is a real
                // node of the spatial tree, not a contained product. Promote it
                // to a child node so it shows in the hierarchy (#1075); anything
                // that isn't itself a spatial node stays a contained element.
                //
                // Recorded even when an aggregate also names the child: whether
                // that aggregate's parent is reachable from the root is not
                // known here, and an edge from an orphan or from the child's
                // own descendant must not take the space out of the tree
                // (#4689). `ContainmentPlan` lets a settled aggregate win.
                if spatial_nodes.contains_key(&child_id) {
                    if let Some(parent) = spatial_nodes.get_mut(&parent_id) {
                        parent.contained.push(child_id);
                    }
                    if let Some(child) = spatial_nodes.get_mut(&child_id) {
                        child.named_as_child = true;
                    }
                } else if element_rows.insert((parent_id, child_id)) {
                    if let Some(parent) = spatial_nodes.get_mut(&parent_id) {
                        parent.elements.push(child_id);
                    }
                }
            }
        }
        // `aggregated` now holds only what no containment names.
        attach_aggregated_elements(
            [&self.aggregates, &self.nests],
            parts,
            &aggregated,
            aggregated_elements,
            &mut element_rows,
            &mut spatial_nodes,
        );
        // Referenced-in links are non-owning: they only contribute elements and
        // never promote to (or re-parent) a spatial node, so a space referenced
        // from a second storey can't steal ownership from its containing storey.
        attach_referenced_elements(quick_referenced_links, &mut element_rows, &mut spatial_nodes);
        let root_id = pick_root_id(&spatial_nodes);
        let (spatial_tree, pruned_aggregate_edges) = root_id
            .and_then(|root| {
                build_quick_spatial_tree_node(root, &spatial_nodes, &quick_element_summaries).ok()
            })
            .unzip();
        QuickMetadataBootstrap {
            schema_version: schema_version.to_string(),
            entity_count,
            spatial_tree,
            pruned_aggregate_edges: pruned_aggregate_edges.unwrap_or_default(),
        }
    }
}

fn attach_aggregated_elements(
    link_groups: [&[RecordKey]; 2],
    parts: impl Fn(&RecordKey) -> Option<(u32, Vec<u32>)>,
    aggregated: &FxHashSet<u32>,
    mut aggregated_elements: Vec<(usize, u32, u32)>,
    element_rows: &mut HashSet<(u32, u32)>,
    spatial_nodes: &mut HashMap<u32, QuickSpatialNodeEntry>,
) {
    let mut links = Vec::new();
    if !aggregated.is_empty() {
        links.extend(link_groups.into_iter().flatten());
        links.sort_unstable_by_key(|&&(_, start)| start);
    }
    let wholes = AggregateParents::from_links(
        links
            .into_iter()
            .filter_map(parts)
            .flat_map(|(whole, parts)| parts.into_iter().map(move |part| (whole, part))),
    );
    aggregated_elements.sort_by_key(|&(start, ..)| start);
    for (_, parent_id, child_id) in aggregated_elements {
        if aggregated.contains(&child_id)
            && wholes.parent(child_id) == Some(parent_id)
            && element_rows.insert((parent_id, child_id))
        {
            if let Some(parent) = spatial_nodes.get_mut(&parent_id) {
                parent.elements.push(child_id);
            }
        }
    }
}

fn pick_root_id(spatial_nodes: &HashMap<u32, QuickSpatialNodeEntry>) -> Option<u32> {
    // `type_name` is the raw keyword; `min` rather than `find` because
    // `spatial_nodes` is a HashMap, so a file with two roots (or no
    // IfcProject) would otherwise pick a different tree per run.
    spatial_nodes
        .values()
        .filter(|node| keyword_eq(&node.type_name, "IFCPROJECT"))
        .map(|node| node.express_id)
        .min()
        .or_else(|| {
            // Prefer a node no edge names as a child, but when every node
            // is one (a back-edge to the top node) still build from the
            // lowest id rather than emit no tree (#4689).
            spatial_nodes
                .values()
                .min_by_key(|node| (node.named_as_child, node.express_id))
                .map(|node| node.express_id)
        })
}

fn attach_referenced_elements(
    quick_referenced_links: impl Iterator<Item = (u32, Vec<u32>)>,
    element_rows: &mut HashSet<(u32, u32)>,
    spatial_nodes: &mut HashMap<u32, QuickSpatialNodeEntry>,
) {
    for (parent_id, element_ids) in quick_referenced_links {
        if !spatial_nodes.contains_key(&parent_id) {
            continue;
        }
        for child_id in element_ids {
            // A child that is itself a spatial node keeps the ownership it
            // got from its IfcRelContainedInSpatialStructure/aggregate link.
            if spatial_nodes.contains_key(&child_id) || !element_rows.insert((parent_id, child_id)) {
                continue;
            }
            if let Some(parent) = spatial_nodes.get_mut(&parent_id) {
                parent.elements.push(child_id);
            }
        }
    }
}
