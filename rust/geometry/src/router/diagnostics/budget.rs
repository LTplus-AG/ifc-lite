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
/// the list already names the product and its `GlobalId`. The viewer and the
/// CLI know this name and give it its own line.
const LENGTH_ON_LINE_MM: &str = "length in mm of a sectioned solid on its line";
/// A sectioned solid drawn with fewer pieces than its curve needs.
const PIECES_OF_SPAN: &str = "pieces between two sections of a sectioned solid";

/// A line cut that waits for its walk to end, which names the element.
#[derive(Debug, Clone, Copy)]
pub(super) struct PendingLineCut { source_id: u32, budget: &'static str, drawn: u32, authored: u64 }

impl GeometryRouter {
    /// Keep a line cut until its walk ends: the item step does not know the
    /// element. Silent inside a source scope that does not record, and when
    /// both lengths are the same in whole millimetres.
    #[cold]
    #[inline(never)]
    pub(crate) fn record_line_cut(&self, cut: &crate::processors::LineCut) {
        use crate::processors::LineCut;
        let mm = |length: f64| (length * self.unit_scale() * 1000.0).round();
        let (source_id, budget, drawn, authored) = match *cut {
            LineCut::PastEnd { source_id, drawn, missing } =>
                (source_id, LENGTH_ON_LINE_MM, mm(drawn) as u32, mm(drawn + missing) as u64),
            LineCut::TooFewPieces { source_id, drawn, needed } =>
                (source_id, PIECES_OF_SPAN, drawn as u32, needed as u64),
        };
        let mut state = self.unsupported.borrow_mut();
        if state.records() && u64::from(drawn) != authored {
            state.line_cuts.push(PendingLineCut { source_id, budget, drawn, authored });
        }
    }

    /// Line cuts that wait for a name. A walk reads it when it starts.
    pub(crate) fn pending_line_cuts(&self) -> usize {
        self.unsupported.borrow().line_cuts.len()
    }

    /// Report the line cuts noted since `start`, as `owner`'s. Without an owner
    /// they stay for the walk around this one.
    pub(crate) fn name_line_cuts(&self, start: usize, owner: Option<&DecodedEntity>) {
        if owner.is_some() && self.pending_line_cuts() > start {
            self.report_line_cuts(start, owner);
        }
    }

    #[cold]
    #[inline(never)]
    fn report_line_cuts(&self, start: usize, owner: Option<&DecodedEntity>) {
        let cuts = self.unsupported.borrow_mut().line_cuts.split_off(start);
        for cut in cuts {
            self.record_budget_refusal(cut.source_id, cut.budget, cut.drawn, cut.authored, owner);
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
        self.report_line_cuts(0, None); // a single item's: no walk knows its element
        self.unsupported.borrow_mut().budget_refusals.take()
            .map_or_else(|| (0, Vec::new()), |log| (log.seen.len() as u64, log.entries))
    }

    /// Drain the bounded detail list. Use `take_budget_refusal_report` for totals.
    pub fn take_budget_refusals(&self) -> Vec<BudgetRefusal> {
        self.take_budget_refusal_report().1
    }
}
