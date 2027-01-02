// SPDX-License-Identifier: MPL-2.0
//! Work-budget refusals are safety-policy diagnostics, never unsupported items.
use super::GeometryRouter;
use ifc_lite_core::{slot::IfcRoot, DecodedEntity};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct BudgetRefusal {
    pub budget: String,
    pub limit: u32,
    /// Demand including the refused attempt/list, rather than only admitted work.
    pub reached: u64,
    pub source_id: u32,
    pub product_id: Option<u32>,
    pub product_type: Option<String>,
    #[serde(rename = "GlobalId")]
    pub global_id: Option<String>,
}

/// Owned only after refusal, never carried through successful execution.
#[derive(Debug, Clone)]
pub(crate) struct BudgetProductIdentity {
    id: u32,
    ifc_type: ifc_lite_core::IfcType,
    global_id: Option<String>,
}
impl BudgetProductIdentity {
    #[cold]
    pub(crate) fn from_product(product: &DecodedEntity) -> Self {
        Self { id: product.id, ifc_type: product.ifc_type.clone(),
            global_id: product.get(IfcRoot::GLOBAL_ID.index())
                .and_then(|a| a.as_string()).map(str::to_owned) }
    }
}

/// Maximum retained detail records of a kind per diagnostic drain: work budgets are one
/// kind, [`LENGTH_ON_LINE_MM`] the other. Counts remain complete.
pub const BUDGET_REFUSAL_DETAILS_LIMIT: usize = 16;

#[derive(Default)]
pub(super) struct BudgetRefusalLog {
    entries: Vec<BudgetRefusal>,
    /// Budget names are static, so the dedup key never allocates: one String
    /// per retained detail only, and none for a repeated refusal.
    seen: rustc_hash::FxHashSet<(Option<u32>, u32, &'static str, u32, u64)>,
}

/// `limit` and `reached` of a solid drawn only as far as its line goes: the drawn and the
/// authored length. Not a work budget. It uses this list because the list names the product
/// and its `GlobalId`, and has places of its own there, so neither kind hides the other.
const LENGTH_ON_LINE_MM: &str = "length in mm of a sectioned solid on its line";

impl GeometryRouter {
    /// Report that `solid`, which reaches past its line, is drawn `drawn` mm long. That is
    /// less than `authored`, so the one rounded down and the other up never read the same.
    #[cold]
    #[inline(never)]
    pub(crate) fn record_length_on_line(&self, solid: u32, drawn: f64, authored: f64, product: &DecodedEntity) {
        self.record_budget_refusal(solid, LENGTH_ON_LINE_MM, drawn.floor() as u32, authored.ceil() as u64, Some(product));
    }

    #[cold]
    #[inline(never)]
    pub(crate) fn record_budget_refusal(&self, source_id: u32, budget: &'static str, limit: u32,
        reached: u64, product: Option<&DecodedEntity>) {
        let product = product.map(BudgetProductIdentity::from_product);
        self.record_budget_refusal_identity(source_id, budget, limit, reached, product.as_ref());
    }

    #[cold]
    #[inline(never)]
    pub(crate) fn record_budget_refusal_identity(&self, source_id: u32, budget: &'static str, limit: u32,
        reached: u64, product: Option<&BudgetProductIdentity>) {
        let mut state = self.unsupported.borrow_mut();
        let log = state.budget_refusals.get_or_insert_with(Box::default);
        if !log.seen.insert((product.map(|p| p.id), source_id, budget, limit, reached)) {
            return;
        }
        let line = |name: &str| name == LENGTH_ON_LINE_MM;
        if log.entries.iter().filter(|kept| line(&kept.budget) == line(budget)).count() < BUDGET_REFUSAL_DETAILS_LIMIT {
            log.entries.push(BudgetRefusal {
                budget: budget.into(), limit, reached, source_id,
                product_id: product.map(|p| p.id),
                product_type: product.map(|p| p.ifc_type.to_string()),
                global_id: product.and_then(|p| p.global_id.clone()),
            });
        }
    }

    /// Drain bounded details and the complete distinct-refusal count together.
    /// The dedup set lives until this drain, including across repeated walks.
    pub fn take_budget_refusal_report(&self) -> (u64, Vec<BudgetRefusal>) {
        self.unsupported.borrow_mut().budget_refusals.take()
            .map_or_else(|| (0, Vec::new()), |log| (log.seen.len() as u64, log.entries))
    }

    /// Drain the bounded detail list. Use `take_budget_refusal_report` for totals.
    pub fn take_budget_refusals(&self) -> Vec<BudgetRefusal> {
        self.take_budget_refusal_report().1
    }
}
