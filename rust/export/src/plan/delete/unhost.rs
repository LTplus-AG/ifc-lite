// SPDX-License-Identifier: MPL-2.0
//! The features a delete leaves without a host. References alone do not say
//! that an opening cannot stand without its wall, so the relationships that
//! mean it are named here, once.

use crate::plan::props_lookup::sharing_referrers;
use crate::plan::removal::RemovalReason;

use super::Cascade;

/// The relationships that tie a feature (an opening, a projection, a surface
/// feature) to the element it belongs to, each with the attribute naming the
/// features. `IfcRelAdheresToElement` names a SET of them, the others one.
const HOST_RELATIONSHIPS: [(&str, &str); 3] = [
    ("IFCRELVOIDSELEMENT", "RelatedOpeningElement"),
    ("IFCRELPROJECTSELEMENT", "RelatedFeatureElement"),
    ("IFCRELADHERESTOELEMENT", "RelatedSurfaceFeatures"),
];

/// Where `rel_type` names the features it ties to a host: the attribute's
/// index and name. `None` for any other type, and in a schema that does not
/// declare the relationship (`IfcRelAdheresToElement` before IFC4X3).
pub(super) fn feature_slot(file_schema: &str, rel_type: &str) -> Option<(usize, &'static str)> {
    let &(_, attr) = HOST_RELATIONSHIPS.iter().find(|&&(t, _)| t == rel_type)?;
    Some((crate::plan::attrs::attribute_index(file_schema, rel_type, attr)?, attr))
}

impl Cascade<'_> {
    /// Remove `feature`, which a relationship that is gone or no longer lists
    /// it named at `slot` ([`feature_slot`]), once no relationship of that
    /// kind ties it to a host. IFC requires each feature to belong to exactly
    /// one element (the mandatory `VoidsElements` / `ProjectsElements` /
    /// `AdheresToElement` inverse), so it goes with its host, or with the
    /// relationship itself, whatever else still names it. A second host that
    /// survives (a file breaking the one-host rule) keeps it, and so does an
    /// Add that names it. A patch on it does not: the patch is refused, as a
    /// patch on anything the plan deletes is. Every relationship that lets go
    /// of a feature asks, so the last one decides, in any order. Nothing
    /// happens while the feature's referrers are not collected yet: the
    /// relationship itself always names it. A record that is no feature (a
    /// wall that a malformed file names as an opening) stands without a host
    /// and stays (#15055).
    pub(super) fn unhost(&mut self, (idx, attr): (usize, &str), feature: u32) {
        if !self.index.contains(feature) || self.feature_keepers.contains(&feature) || !self.is_feature(feature) {
            return;
        }
        let rels = sharing_referrers(self.index, self.file_schema, feature, &[attr]);
        if rels.is_empty() {
            // Not collected yet. `prunable` never counts a feature, but once
            // it goes the records it names need counts: asking for its own now
            // collects them in the same pass as its referrers.
            self.index.referrer_count(feature);
            return;
        }
        let stripped = |rel: u32| self.lists.get(&(rel, idx)).is_some_and(|list| list.stripped.contains(&feature));
        if rels.iter().all(|&rel| self.removed.contains(&rel) || stripped(rel)) {
            // Recorded even when the feature already went another way, so which
            // removal the worklist reaches first does not change the answer.
            self.unhosted.insert(feature);
            self.mark_removed(feature, RemovalReason::Unhosted);
        }
    }

    fn is_feature(&self, id: u32) -> bool {
        self.index.type_of(id).is_some_and(|class| ifc_lite_core::is_subtype_of_for_schema(self.file_schema, &class, "IFCFEATUREELEMENT"))
    }
}

#[cfg(test)]
#[path = "unhost_tests.rs"]
mod tests;
