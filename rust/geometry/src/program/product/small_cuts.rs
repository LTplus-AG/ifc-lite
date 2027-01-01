// SPDX-License-Identifier: MPL-2.0
//! Which item of a product may leave small cuts out (#16101).
use super::ProductItems;
use crate::program::boolean::is_boolean;
use crate::GeometryRouter;
use ifc_lite_core::IfcType;

/// The item that may leave small cuts out. Only the one boolean item that is drawn for a
/// product may, if no mapped item is drawn beside it. So what an item may leave out is all
/// that the product loses, no larger than it is written, and no other product is given a
/// mesh from a mapping that misses something. Nor may the host of an opening or the body of
/// one: there the cuts left out could meet the opening. So it is only asked for a product
/// that no opening is cut into ([`super::ProductControl::without_openings`]).
pub(super) fn may_leave_small_cuts_out(plan: &ProductItems, router: &GeometryRouter) -> Option<u32> {
    let mut solids = plan.representations.iter().flat_map(|(_, items)| items)
        .filter(|item| is_boolean(item) || item.ifc_type == IfcType::IfcMappedItem);
    let item = solids.next().filter(|item| is_boolean(item) && router.treats_small_cuts_apart(&item.ifc_type))?;
    solids.next().is_none().then_some(item.id)
}

#[cfg(test)]
#[path = "small_cuts_tests.rs"]
mod tests;
