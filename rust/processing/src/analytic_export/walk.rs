// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One bounded body-representation walk for flattened and reusable analytics.

use std::collections::{BTreeMap, HashMap, HashSet};
use ifc_lite_core::{
    build_entity_index, has_geometry_by_name, DecodedEntity, EntityDecoder, EntityScanner, IfcType,
};
use ifc_lite_geometry::analytic::{AnalyticExtrusion, AnalyticSweptDisk};
use ifc_lite_geometry::GeometryRouter;
use crate::prepass::resolve_unit_scales;
use crate::project_units::ProjectUnitPlan;
use crate::unit_routers::UnitRouters;
use nalgebra::Matrix4;

use super::definitions::{
    SweptDiskDefinition, SweptDiskDefinitions, SweptDiskInstance, SweptDiskSourceKey,
};
use super::extrusion_definitions::{
    profile_segment_count, ExtrusionDefinition, ExtrusionDefinitions,
};
use super::mapped::MappedSourceCache;
use super::{SweptDiskDescriptions, MAX_ITEM_DEPTH, MAX_VISITED_ITEMS};

mod items;
mod seed;
use seed::seed_product;

struct WalkItem {
    item: DecodedEntity,
    transform: Matrix4<f64>,
    path: Vec<u32>,
    map_path: Vec<u32>,
    representation_id: u32,
    ancestors: Vec<u32>,
    source_modified: bool,
}

struct ProductWalk {
    id: u32,
    failed: bool,
    stack: Vec<WalkItem>,
    descriptions: Vec<super::SweptDiskOccurrence>,
    pending_sources: BTreeMap<SweptDiskSourceKey, SweptDiskDefinition>,
    pending_instances: Vec<SweptDiskInstance>,
    pending_extrusion_sources: BTreeMap<SweptDiskSourceKey, ExtrusionDefinition>,
    pending_extrusion_instances: Vec<SweptDiskInstance>,
    emitted_segments: usize,
    emitted_profile_segments: usize,
}

struct WalkState<'a> {
    unit_scale: f64,
    collect_descriptions: bool,
    /// Whether the projects of the file differ in their plane-angle unit.
    mixed_angles: bool,
    decoder: EntityDecoder<'a>,
    /// Router and `unit_scale` of the project that owns the current product.
    router: &'a GeometryRouter,
    mapped_sources: &'a mut MappedSourceCache,
    result: SweptDiskDescriptions,
    definitions: Option<SweptDiskDefinitions>,
    extrusions: Option<ExtrusionDefinitions>,
    cache: HashMap<u32, AnalyticSweptDisk>,
    cached_segments: usize,
    /// Published sources by their place in `definitions`, and in `extrusions` below.
    known_sources: BTreeMap<SweptDiskSourceKey, usize>,
    total_instances: usize,
    total_source_segments: usize,
    extrusion_cache: HashMap<u32, AnalyticExtrusion>,
    cached_profile_segments: usize,
    known_extrusions: BTreeMap<SweptDiskSourceKey, usize>,
    total_extrusion_instances: usize,
    total_profile_segments: usize,
}

pub(super) struct ExtractResult {
    pub descriptions: SweptDiskDescriptions,
    pub definitions: Option<SweptDiskDefinitions>,
    pub extrusions: Option<ExtrusionDefinitions>,
}

const MAX_CACHED_SEGMENTS: usize = 100_000;
const MAX_TOTAL_INSTANCES: usize = 100_000;

/// Extract exact swept-disk definitions for product occurrences, optionally
/// restricted to a set of product STEP IDs. An empty set returns no products.
/// Unsupported directrices are reported in each record's `status`; malformed
/// representation walks are reported in `diagnostics` and omitted atomically
/// for the affected product.
pub(super) fn extract(
    content: &[u8],
    ids: Option<&HashSet<u32>>,
    collect_definitions: bool,
    collect_descriptions: bool,
    collect_extrusions: bool,
) -> ExtractResult {
    let mut mapped_sources = MappedSourceCache::new();
    extract_with_source_cache(
        content,
        ids,
        collect_definitions,
        collect_descriptions,
        collect_extrusions,
        &mut mapped_sources,
    )
}

fn extract_with_source_cache(
    content: &[u8],
    ids: Option<&HashSet<u32>>,
    collect_definitions: bool,
    collect_descriptions: bool,
    collect_extrusions: bool,
    mapped_sources: &mut MappedSourceCache,
) -> ExtractResult {
    let result = SweptDiskDescriptions::default();
    if !collect_definitions && !collect_extrusions && ids.is_some_and(HashSet::is_empty) {
        return ExtractResult {
            descriptions: result,
            definitions: None,
            extrusions: None,
        };
    }
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);
    let unit_scale = decoder.length_unit_scale();
    let first_scales = resolve_unit_scales(content, None, &mut decoder);
    let units = ProjectUnitPlan::from_decoder(content, &first_scales, &mut decoder);
    let definitions = collect_definitions.then(|| SweptDiskDefinitions::new(content, unit_scale));
    let extrusions = collect_extrusions.then(|| ExtrusionDefinitions::new(content, unit_scale));
    if ids.is_some_and(HashSet::is_empty) {
        return ExtractResult {
            descriptions: result,
            definitions,
            extrusions,
        };
    }
    let mut first = GeometryRouter::with_scale(unit_scale);
    // Projects differ: an unreadable length unit of the first one says nothing
    // about its products, as for a later project (#7678).
    if !units.is_uniform() && first_scales.length_unit_refused.is_some() {
        first.refuse_length_unit();
    }
    let routers = UnitRouters::new(&units, &first);
    let mut state = WalkState {
        unit_scale,
        collect_descriptions,
        mixed_angles: units.mixed_plane_angles(),
        decoder,
        router: &first,
        mapped_sources,
        result,
        definitions,
        extrusions,
        cache: HashMap::new(),
        cached_segments: 0,
        known_sources: BTreeMap::new(),
        total_instances: 0,
        total_source_segments: 0,
        extrusion_cache: HashMap::new(),
        cached_profile_segments: 0,
        known_extrusions: BTreeMap::new(),
        total_extrusion_instances: 0,
        total_profile_segments: 0,
    };
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if !has_geometry_by_name(type_name) || ids.is_some_and(|wanted| !wanted.contains(&id)) {
            continue;
        }
        let element = match state.decoder.decode_at_uncached(start, end) {
            Ok(element) if element.ifc_type.is_subtype_of(IfcType::IfcProduct) => element,
            Ok(_) => continue,
            Err(error) => {
                state
                    .result
                    .diagnostics
                    .push(format!("product #{id}: decode: {error}"));
                continue;
            }
        };
        if !units.is_uniform() && !state.enter_project(id, &routers) {
            continue;
        }
        let stack = match seed_product(&element, &mut state.decoder, state.router) {
            Ok(Some(stack)) => stack,
            Ok(None) => continue,
            Err(message) => {
                state.result.diagnostics.push(message);
                continue;
            }
        };
        let product = state.walk_product(id, stack);
        state.commit_product(product);
    }
    if let Some(view) = &mut state.definitions {
        view.diagnostics.extend(state.result.diagnostics.iter().cloned());
    }
    if let Some(view) = &mut state.extrusions {
        view.diagnostics.extend(state.result.diagnostics.iter().cloned());
    }
    ExtractResult {
        descriptions: state.result,
        definitions: state.definitions,
        extrusions: state.extrusions,
    }
}

impl<'a> WalkState<'a> {
    /// Read product `id` in the units of its own project (#14634). `false`,
    /// with a diagnostic, when that project's length unit cannot be read.
    fn enter_project(&mut self, id: u32, routers: &'a UnitRouters<'a>) -> bool {
        let Some(router) = routers.of(id, &mut self.decoder) else {
            self.result.diagnostics.push(format!(
                "product #{id}: the length unit of its project cannot be read"
            ));
            return false;
        };
        if !std::ptr::eq(router, self.router) {
            self.router = router;
            self.unit_scale = routers.units().scales_for(id).length_unit_scale;
            // A record shared with another project was read in its units.
            self.cache.clear();
            self.extrusion_cache.clear();
            (self.cached_segments, self.cached_profile_segments) = (0, 0);
            self.mapped_sources.clear();
        }
        true
    }

    fn walk_product(&mut self, id: u32, stack: Vec<WalkItem>) -> ProductWalk {
        let mut product = ProductWalk {
            id,
            failed: stack.len() > MAX_VISITED_ITEMS,
            stack,
            descriptions: Vec::new(),
            pending_sources: BTreeMap::new(),
            pending_instances: Vec::new(),
            pending_extrusion_sources: BTreeMap::new(),
            pending_extrusion_instances: Vec::new(),
            emitted_segments: 0,
            emitted_profile_segments: 0,
        };
        if product.failed {
            self.result
                .diagnostics
                .push(format!("product #{id}: too many representation items"));
            return product;
        }
        let mut visited = 0;
        while !product.failed {
            let Some(node) = product.stack.pop() else {
                break;
            };
            visited += 1;
            if visited > MAX_VISITED_ITEMS
                || node.ancestors.len() >= MAX_ITEM_DEPTH
                || node.ancestors.contains(&node.item.id)
            {
                self.result.diagnostics.push(format!(
                    "product #{id}: representation walk exceeded bound or encountered a cycle at #{}",
                    node.item.id
                ));
                product.failed = true;
                break;
            }
            let mut ancestors = node.ancestors.clone();
            ancestors.push(node.item.id);
            self.visit_item(&mut product, node, ancestors);
        }
        product
    }

    fn commit_product(&mut self, product: ProductWalk) {
        if product.failed {
            return;
        }
        let id = product.id;
        if !product.descriptions.is_empty() {
            if let Some(view) = &mut self.definitions {
                let new_segments: usize = product
                    .pending_sources
                    .iter()
                    .filter(|(key, _)| !self.known_sources.contains_key(*key))
                    .map(|(_, source)| source.directrix.len())
                    .sum();
                if product.pending_instances.len()
                    > MAX_TOTAL_INSTANCES.saturating_sub(self.total_instances)
                {
                    view.diagnostics
                        .push(format!("product #{id}: source instances exceed total output budget"));
                } else if new_segments
                    > MAX_CACHED_SEGMENTS.saturating_sub(self.total_source_segments)
                {
                    view.diagnostics
                        .push(format!("product #{id}: source segments exceed total output budget"));
                } else {
                    for (key, source) in product.pending_sources {
                        if self.known_sources.insert(key, view.sources.len()).is_none() {
                            view.sources.push(source);
                        }
                    }
                    self.total_source_segments += new_segments;
                    self.total_instances += product.pending_instances.len();
                    view.instances.insert(id, product.pending_instances);
                }
            }
            if self.collect_descriptions {
                self.result.elements.insert(id, product.descriptions);
            }
        }
        if !product.pending_extrusion_instances.is_empty() {
            let view = self
                .extrusions
                .as_mut()
                .expect("extrusion collection requested");
            let new_segments: usize = product
                .pending_extrusion_sources
                .iter()
                .filter(|(key, _)| !self.known_extrusions.contains_key(*key))
                .map(|(_, source)| profile_segment_count(&source.source))
                .sum();
            if product.pending_extrusion_instances.len()
                > MAX_TOTAL_INSTANCES.saturating_sub(self.total_extrusion_instances)
            {
                view.diagnostics.push(format!(
                    "product #{id}: extrusion instances exceed total output budget"
                ));
            } else if new_segments
                > MAX_CACHED_SEGMENTS.saturating_sub(self.total_profile_segments)
            {
                view.diagnostics.push(format!(
                    "product #{id}: extrusion profile segments exceed total output budget"
                ));
            } else {
                for (key, source) in product.pending_extrusion_sources {
                    if self.known_extrusions.insert(key, view.sources.len()).is_none() {
                        view.sources.push(source);
                    }
                }
                self.total_profile_segments += new_segments;
                self.total_extrusion_instances += product.pending_extrusion_instances.len();
                view.instances.insert(id, product.pending_extrusion_instances);
            }
        }
    }
}

#[cfg(test)]
#[path = "walk_tests.rs"]
mod tests;
