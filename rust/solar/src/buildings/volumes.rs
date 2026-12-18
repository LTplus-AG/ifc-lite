// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{groups::same_roof, height, is_building, minimum, positive_tag, Tags};

/// Whether the original relation represents this way without a separate mesh.
pub(super) fn covered(relation: &Tags, way: &Tags, solid: bool) -> bool {
    if !is_building(way) {
        return true;
    }
    if positive_tag(way, "building:part") {
        return solid
            && positive_tag(relation, "building:part")
            && same_roof(relation, way)
            && minimum(relation) == minimum(way)
            && height(relation, None).0 == height(way, None).0;
    }
    if way.contains_key("roof:shape") && !same_roof(relation, way) {
        return false;
    }
    // A default three-storey estimate is not a separate mapped volume.
    let measured = [
        "height",
        "building:levels",
        "min_height",
        "building:min_level",
    ]
    .iter()
    .any(|key| way.contains_key(*key));
    !measured
        || (solid
            && minimum(way) >= minimum(relation)
            && height(way, None).0 <= height(relation, None).0)
}

/// A mapped storey above or below the relation can have its own roof.
pub(super) fn shares_span(relation: &Tags, way: &Tags) -> bool {
    let explicit_top =
        |tags: &Tags| tags.contains_key("height") || tags.contains_key("building:levels");
    if !is_building(way) {
        return true;
    }
    let explicit_base =
        |tags: &Tags| tags.contains_key("min_height") || tags.contains_key("building:min_level");
    // A separately mapped roof with its own base cannot replace the
    // relation down to its implicit ground floor. Bare dimensions can
    // still complete a partially tagged ring.
    if explicit_base(way) && minimum(relation) != minimum(way)
        && (explicit_base(relation) || (explicit_top(relation) && way.contains_key("roof:shape")))
    {
        return false;
    }
    if !explicit_top(relation) {
        return true;
    }
    let top = height(relation, None).0;
    minimum(way) < top && (!explicit_top(way) || height(way, None).0 == top)
}

pub(super) fn mark_outlines(
    buildings: &mut [super::Building<'_>],
    input: &super::Input,
    remaining: &mut usize,
) -> Result<(), String> {
    use super::super::{mesh::RoofMesh, overlap::Footprints};
    use std::collections::HashMap;

    // Only ungrouped buildings share the spatial fallback.
    let mut groups = HashMap::<_, Footprints>::new();
    for b in buildings.iter() {
        if positive_tag(&b.tags, "building:part")
            && minimum(&b.tags) <= 0.
            && !b.excluded
        {
            for polygon in b.polygons.iter().filter(|p| !p.excluded) {
                groups.entry(b.group).or_default().add_polygon(polygon, input, remaining)?;
            }
        }
    }
    if !groups.is_empty() {
        for parts in groups.values_mut() {
            parts.finish();
        }
        for b in buildings {
            if minimum(&b.tags) > 0. || positive_tag(&b.tags, "building:part") {
                continue;
            }
            let Some(parts) = groups.get(&b.group) else { continue };
            for polygon in &mut b.polygons {
                let roof = RoofMesh::new(polygon)?;
                polygon.outline = parts.covers(
                    roof.projected_triangles(input),
                    f64::NEG_INFINITY..=f64::INFINITY,
                    remaining,
                )?;
            }
        }
    }
    Ok(())
}
