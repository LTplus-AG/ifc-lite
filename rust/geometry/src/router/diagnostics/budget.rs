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

/// Maximum retained detail records per diagnostic drain. Counts remain complete.
pub const BUDGET_REFUSAL_DETAILS_LIMIT: usize = 16;

#[derive(Default)]
pub(super) struct BudgetRefusalLog {
    entries: Vec<BudgetRefusal>,
    /// Budget names are static, so the dedup key never allocates: one String
    /// per retained detail only, and none for a repeated refusal.
    seen: rustc_hash::FxHashSet<(Option<u32>, u32, &'static str, u32, u64)>,
}

/// `limit` and `reached` of a solid drawn only up to the end of its line: the
/// drawn and the authored length. Not a work budget: it uses this list because
/// the list already names the product and its `GlobalId`.
const LENGTH_ON_LINE_MM: &str = "length in mm of a sectioned solid on its line";

impl GeometryRouter {
    /// The product is filled in by [`Self::name_line_cuts`]; the item step does
    /// not know it. Silent inside a source scope that does not record.
    #[cold]
    #[inline(never)]
    pub(crate) fn record_line_cut(&self, cut: &crate::processors::LineCut) {
        if self.unsupported.borrow().records() {
            let mm = |length: f64| (length * self.unit_scale() * 1000.0).round();
            self.record_budget_refusal(cut.source_id, LENGTH_ON_LINE_MM, mm(cut.drawn) as u32,
                mm(cut.drawn + cut.missing) as u64, None);
        }
    }

    /// Give line cuts without a product to `product`. Called after every
    /// accepted step, so it is one check while nothing was refused.
    pub(crate) fn name_line_cuts(&self, product: &DecodedEntity) {
        let mut state = self.unsupported.borrow_mut();
        let Some(log) = state.budget_refusals.as_mut() else { return };
        for entry in log.entries.iter_mut().filter(|e| e.product_id.is_none() && e.budget == LENGTH_ON_LINE_MM) {
            let owner = BudgetProductIdentity::from_product(product);
            entry.product_id = Some(owner.id);
            entry.product_type = Some(owner.ifc_type.to_string());
            entry.global_id = owner.global_id;
        }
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
        if log.entries.len() < BUDGET_REFUSAL_DETAILS_LIMIT {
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
