// SPDX-License-Identifier: MPL-2.0
//! The failures of one boolean item, shared by every product that uses the
//! item, and the counts that many products' items add up to (#4083).

use super::aggregate::sort_reasons;
use super::{count_attributed_products, GeometryDiagnostics, ReasonCount, UNATTRIBUTED_PRODUCT_ID};
use crate::BoolFailure;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

/// How many records one item keeps. Its counts cover the rest.
const MAX_ITEM_RECORDS: usize = 64;

/// What one boolean item failed at. A clone shares the records, so a product
/// that reuses the item's mesh holds its failures without copying them.
#[derive(Debug, Clone)]
pub struct ItemFailures(Arc<Recorded>);

#[derive(Debug)]
struct Recorded {
    records: Box<[BoolFailure]>,
    /// Every failure by reason label, including those past the record limit.
    reasons: Box<[(&'static str, u64)]>,
}

impl ItemFailures {
    /// `None` for an item that lost nothing.
    pub(crate) fn new(mut records: Vec<BoolFailure>) -> Option<Self> {
        if records.is_empty() {
            return None;
        }
        let mut reasons: Vec<(&'static str, u64)> = Vec::new();
        for record in &records {
            count_reason(&mut reasons, record.reason.label(), 1);
        }
        records.truncate(MAX_ITEM_RECORDS);
        Some(Self(Arc::new(Recorded {
            records: records.into_boxed_slice(),
            reasons: reasons.into_boxed_slice(),
        })))
    }

    /// How many failures the item had.
    pub fn total(&self) -> u64 {
        self.0.reasons.iter().map(|(_, count)| count).sum()
    }

    /// The first failures, in the order they were recorded: all of them unless
    /// the item had more than 64. [`Self::total`] counts every one.
    pub fn records(&self) -> &[BoolFailure] {
        &self.0.records
    }

    #[cfg(test)]
    pub(crate) fn shares_records_with(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// Add `count` to `reason`. There are only as many entries as reason labels.
fn count_reason(reasons: &mut Vec<(&'static str, u64)>, reason: &'static str, count: u64) {
    match reasons.iter_mut().find(|(known, _)| *known == reason) {
        Some((_, total)) => *total += count,
        None => reasons.push((reason, count)),
    }
}

/// One product's failures at its final drain, from
/// [`GeometryRouter::finish_product_failures`](crate::GeometryRouter::finish_product_failures).
#[derive(Debug)]
#[non_exhaustive]
pub struct ProductFailures {
    /// The cuts of the product's openings by product id, and the processor logs
    /// under [`UNATTRIBUTED_PRODUCT_ID`].
    pub records: FxHashMap<u32, Vec<BoolFailure>>,
    /// The product's boolean items, one entry each. Not in `records`.
    pub items: Vec<ItemFailures>,
}

/// The item failures of many products, counted as the products arrive. Holds
/// one count per reason and the ids of the products, never the records.
#[derive(Debug, Clone, Default)]
pub struct ItemFailureCounts {
    reasons: Vec<(&'static str, u64)>,
    products: FxHashSet<u32>,
}

impl ItemFailureCounts {
    /// Count `items` for `product`, once each.
    pub fn add(&mut self, product: u32, items: &[ItemFailures]) {
        if items.is_empty() {
            return;
        }
        if product != UNATTRIBUTED_PRODUCT_ID {
            self.products.insert(product);
        }
        for item in items {
            for &(reason, count) in item.0.reasons.iter() {
                count_reason(&mut self.reasons, reason, count);
            }
        }
    }

    /// Every counted failure.
    pub fn total(&self) -> u64 {
        self.reasons.iter().map(|(_, count)| count).sum()
    }

    /// The counted failures by reason label, in no particular order.
    pub fn reasons(&self) -> impl Iterator<Item = (&'static str, u64)> + '_ {
        self.reasons.iter().copied()
    }

    /// Products with a failure here or in `csg_failures`, each counted once.
    pub fn products_with_failures(&self, csg_failures: &FxHashMap<u32, Vec<BoolFailure>>) -> u64 {
        let only_here = self
            .products
            .iter()
            .filter(|&id| csg_failures.get(id).is_none_or(Vec::is_empty))
            .count() as u64;
        count_attributed_products(csg_failures) + only_here
    }
}

impl GeometryDiagnostics {
    /// Add item failures that were counted apart from `csg_failures`, the map
    /// this value was aggregated from.
    pub fn with_item_failures(
        mut self,
        items: &ItemFailureCounts,
        csg_failures: &FxHashMap<u32, Vec<BoolFailure>>,
    ) -> Self {
        self.total_csg_failures += items.total();
        self.products_with_failures = items.products_with_failures(csg_failures);
        for (reason, count) in items.reasons() {
            match self.failures_by_reason.iter_mut().find(|known| known.reason == reason) {
                Some(known) => known.count += count,
                None => self.failures_by_reason.push(ReasonCount { reason: reason.to_string(), count }),
            }
        }
        sort_reasons(&mut self.failures_by_reason);
        self
    }
}
