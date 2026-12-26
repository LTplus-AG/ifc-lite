/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! The element -> spatial-container lookup tables of `SpatialHierarchyData`
//! (`element_to_storey` and friends), split out of `spatial.rs` for the
//! module-size ratchet. Built after the node tree so the storey ruling can
//! tell a project-reachable storey from a rescued orphan (#4310).

use super::super::aggregate_parent::{storey_through_wholes, AggregateParents};
use super::super::types::{Relationship, SpatialNode};
use super::spatial_canonical_parent::part_links;
use rustc_hash::{FxHashMap, FxHashSet};

pub(super) struct ElementLookups {
    pub storey: Vec<(u32, u32)>,
    pub building: Vec<(u32, u32)>,
    pub site: Vec<(u32, u32)>,
    pub space: Vec<(u32, u32)>,
}

/// The `members` rows of `SpatialMaps` (`(container, element)`, never a spatial
/// node as element) bucketed by container type.
/// `project_reachable` is the node set BEFORE orphan rescue; only those
/// storeys compete for the first-declared storey slot.
pub(super) fn build_element_lookups(
    relationships: &[Relationship],
    members: &[(u32, u32)],
    wholes: &AggregateParents,
    nodes_map: &FxHashMap<u32, SpatialNode>,
    project_reachable: &FxHashSet<u32>,
    is_building_like_spatial_type: impl Fn(&str) -> bool,
    is_space_like_spatial_type: impl Fn(&str) -> bool,
) -> ElementLookups {
    let mut element_to_storey = Vec::new();
    let mut element_to_building = Vec::new();
    let mut element_to_site = Vec::new();
    let mut element_to_space = Vec::new();

    // #4310 parity: `packages/parser`'s `elementToStorey` resolves a malformed
    // file naming the same element in more than one `IfcRelContainedInSpatialStructure`
    // edge (two different storeys both containing the same wall) to the
    // FIRST-declared edge, matching `packages/query`'s `containedIn()`. Before
    // this fix, `element_to_storey` here just pushed every matching relation
    // pair in file order with no winner picked at this layer at all - the
    // Parquet lookup table then carried BOTH `(element, StoreyA)` and
    // `(element, StoreyB)` rows, and `packages/server-client`'s
    // `data-model-decoder.ts` flattens that table into a `Map` with a plain
    // forward `for` loop and unconditional `map.set`, so the LAST row in file
    // order silently won - the opposite of the ruling. Deduping to the
    // first-declared row here, before serialization, makes that flattening
    // step correct regardless of its own iteration order and keeps this one
    // lookup table consistent with the wasm/parser path's `elementToStorey`.
    //
    // Only storeys reachable from IfcProject compete for the first-declared
    // slot - packages/parser never visits a rescued orphan storey, so an
    // orphan declared before a reachable storey must not claim the element
    // there either. An element contained ONLY in orphan storeys still keeps
    // its first-declared orphan row (the orphan is a rescued root here, and
    // dropping the row would lose data the parser has no equivalent for).
    let mut storey_claimed: FxHashSet<u32> = FxHashSet::default();
    let mut orphan_storey_claimed: FxHashSet<u32> = FxHashSet::default();
    let mut element_to_orphan_storey: Vec<(u32, u32)> = Vec::new();

    for &(spatial_id, element_id) in members {
        let Some(spatial_node) = nodes_map.get(&spatial_id) else { continue };
        let type_upper = spatial_node.type_name.to_uppercase();
        if type_upper == "IFCBUILDINGSTOREY" {
            // First-declared wins: an element already claimed by an
            // earlier-declared storey ignores every later-declared one.
            if !project_reachable.contains(&spatial_id) {
                if orphan_storey_claimed.insert(element_id) {
                    element_to_orphan_storey.push((element_id, spatial_id));
                }
            } else if storey_claimed.insert(element_id) {
                element_to_storey.push((element_id, spatial_id));
            }
        } else if is_building_like_spatial_type(&type_upper) {
            element_to_building.push((element_id, spatial_id));
        } else if type_upper == "IFCSITE" {
            element_to_site.push((element_id, spatial_id));
        } else if is_space_like_spatial_type(&type_upper) {
            element_to_space.push((element_id, spatial_id));
        }
    }

    // #11468 parity with `packages/parser`'s `elementToStorey`: the aggregated
    // parts of a directly contained element are on its storey, and so is an
    // IfcSpace/IfcSpatialZone that a project-reachable storey aggregates (also
    // one nested in another space, #14643) and an element contained in it, with
    // its parts. A part follows its own whole (#14614); one whose own whole is on no
    // storey follows another that names it. Direct containment in a reachable storey wins, so this runs after
    // those rows are in. The walk goes through space-like nodes only. An
    // element reached through spaces on several storeys goes to the lowest
    // storey id; the parser applies the same rule. A space that is part of the
    // building, say, is on the first reachable storey that contains it.
    claim_through_spaces(
        relationships,
        wholes,
        nodes_map,
        project_reachable,
        &element_to_space,
        &is_space_like_spatial_type,
        &mut element_to_storey,
    );

    // Orphan-only elements keep their first-declared orphan storey. They go in
    // after the space claim: the parser never visits an orphan storey, so a
    // reachable storey reached through a space wins over it there too.
    let claimed: FxHashSet<u32> = element_to_storey.iter().map(|(e, _)| *e).collect();
    for (element_id, spatial_id) in element_to_orphan_storey {
        if !claimed.contains(&element_id) {
            element_to_storey.push((element_id, spatial_id));
        }
    }

    ElementLookups {
        storey: element_to_storey,
        building: element_to_building,
        site: element_to_site,
        space: element_to_space,
    }
}

fn claim_through_spaces(
    relationships: &[Relationship],
    wholes: &AggregateParents,
    nodes_map: &FxHashMap<u32, SpatialNode>,
    project_reachable: &FxHashSet<u32>,
    element_to_space: &[(u32, u32)],
    is_space_like_spatial_type: &impl Fn(&str) -> bool,
    element_to_storey: &mut Vec<(u32, u32)>,
) {
    let mut parts: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for (whole, part) in part_links(relationships) {
        parts.entry(whole).or_default().push(part);
    }
    let owned = element_to_storey.iter().map(|(e, _)| *e).collect();
    let mut claims = StoreyClaims { parts, wholes, owned, rows: element_to_storey, other_parts: Vec::new() };
    // The parts of a directly held element are on its storey (packages/parser
    // propagates it to them), so they get that row first and the space claim
    // below cannot hand them to another storey.
    for i in 0..claims.rows.len() {
        let (element_id, storey) = claims.rows[i];
        claims.claim_parts(element_id, storey);
    }

    let mut elements_in_space: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for (element_id, space_id) in element_to_space {
        elements_in_space.entry(*space_id).or_default().push(*element_id);
    }
    let mut storeys: Vec<u32> = project_reachable
        .iter()
        .copied()
        .filter(|id| {
            nodes_map
                .get(id)
                .is_some_and(|n| n.type_name.eq_ignore_ascii_case("IFCBUILDINGSTOREY"))
        })
        .collect();
    // Lowest storey id first, so it wins an element reached from several storeys.
    storeys.sort_unstable();
    // Spaces the tree shows below neither a storey nor a space, by the first storey containing them.
    let is_space = |id: u32| {
        nodes_map
            .get(&id)
            .is_some_and(|n| is_space_like_spatial_type(&n.type_name.to_uppercase()))
    };
    let mut contained_spaces: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut contained: FxHashSet<u32> = FxHashSet::default();
    for rel in relationships {
        if rel
            .rel_type
            .eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE")
            && storeys.binary_search(&rel.relating_id).is_ok()
            && project_reachable.contains(&rel.related_id)
            && is_space(rel.related_id)
        {
            let parent = nodes_map[&rel.related_id].parent_id;
            if !is_space(parent)
                && storeys.binary_search(&parent).is_err()
                && contained.insert(rel.related_id)
            {
                contained_spaces
                    .entry(rel.relating_id)
                    .or_default()
                    .push(rel.related_id);
            }
        }
    }
    let mut visited: FxHashSet<u32> = FxHashSet::default();
    for storey in storeys {
        let mut pending: Vec<u32> = nodes_map[&storey].children_ids.clone();
        pending.extend(contained_spaces.get(&storey).into_iter().flatten());
        while let Some(id) = pending.pop() {
            let Some(node) = nodes_map.get(&id) else { continue };
            if !is_space_like_spatial_type(&node.type_name.to_uppercase()) || !visited.insert(id) {
                continue;
            }
            claims.claim(id, storey);
            for element_id in elements_in_space.get(&id).into_iter().flatten() {
                if claims.claim(*element_id, storey) {
                    claims.claim_parts(*element_id, storey);
                }
            }
            pending.extend(node.children_ids.iter().copied());
        }
    }
    claims.claim_rest(|id| nodes_map.contains_key(&id));
}

/// Gives elements their storey rows. The twin of `StoreyClaims` in
/// `packages/parser/src/spatial-space-claims.ts`.
struct StoreyClaims<'a> {
    parts: FxHashMap<u32, Vec<u32>>,
    wholes: &'a AggregateParents,
    /// Every element that has a storey row; also the visited set of the part
    /// walks, so a cycle or a shared part stops there.
    owned: FxHashSet<u32>,
    rows: &'a mut Vec<(u32, u32)>,
    /// Parts reached from a whole that is not their own, for `claim_rest`.
    other_parts: Vec<u32>,
}

impl StoreyClaims<'_> {
    /// Whether the element had no storey yet.
    fn claim(&mut self, element: u32, storey: u32) -> bool {
        let free = self.owned.insert(element);
        if free {
            self.rows.push((element, storey));
        }
        free
    }

    /// Puts every part of `root` on the storey that has none yet, each from its own whole.
    fn claim_parts(&mut self, root: u32, storey: u32) {
        let mut pending = vec![root];
        while let Some(whole) = pending.pop() {
            for part in self.parts.get(&whole).into_iter().flatten().copied() {
                if self.owned.contains(&part) {
                    continue;
                }
                if self.wholes.parent(part) == Some(whole) {
                    self.owned.insert(part);
                    self.rows.push((part, storey));
                    pending.push(part);
                } else {
                    self.other_parts.push(part);
                }
            }
        }
    }

    /// A part whose own whole is on no storey takes that of the first other
    /// whole, as declared, that is on one.
    fn claim_rest(&mut self, is_node: impl Fn(u32) -> bool) {
        let wholes = self.wholes;
        let wholes_of = |id| {
            let mut wholes = wholes.in_order(id);
            wholes.retain(|&whole| !is_node(whole));
            wholes
        };
        let mut known = FxHashMap::default();
        let mut held: Option<FxHashMap<u32, u32>> = None;
        // Claiming one can add to the list.
        let mut next = 0;
        while let Some(&part) = self.other_parts.get(next) {
            next += 1;
            if self.owned.contains(&part) {
                continue;
            }
            let held = held.get_or_insert_with(|| self.rows.iter().copied().collect());
            if let Some(storey) = storey_through_wholes(part, held, wholes_of, &mut known) {
                self.claim(part, storey);
                self.claim_parts(part, storey);
            }
        }
    }
}
