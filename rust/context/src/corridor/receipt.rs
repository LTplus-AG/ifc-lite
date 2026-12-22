// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{CorridorPlan, CorridorRequest};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CorridorCoverageState { Received, Partial, Unavailable, Omitted }
#[derive(Debug, Serialize)]
pub struct CorridorChainageCoverage {
    pub source: String,
    pub distance_range_m: [f64; 2],
    pub state: CorridorCoverageState,
}
/// Per-window provider receipt, separate from geometry planning and camera state.
/// A successful empty response counts as received; Partial/Unavailable never do.
/// The caller records Received only after validating the full window response.
pub struct CorridorReceipt<'a> {
    plan: &'a CorridorPlan,
    request: &'a CorridorRequest,
    states: Vec<CorridorCoverageState>,
}
impl<'a> CorridorReceipt<'a> {
    pub fn new(plan: &'a CorridorPlan, request: &'a CorridorRequest) -> Self {
        Self { plan, request, states: vec![CorridorCoverageState::Omitted; plan.windows.len()] }
    }
    pub fn record(&mut self, window: usize, state: CorridorCoverageState) -> Result<(), String> {
        let slot = self.states.get_mut(window).ok_or("corridor receipt window missing")?;
        *slot = state;
        Ok(())
    }
    pub fn coverage(&self) -> Vec<CorridorChainageCoverage> {
        let mut result: Vec<CorridorChainageCoverage> = Vec::new();
        let mut append = |source: &str, range: [f64; 2], state| {
            if let Some(last) = result.last_mut() {
                if last.source == source && last.state == state && last.distance_range_m[1] == range[0] {
                    last.distance_range_m[1] = range[1]; return;
                }
            }
            result.push(CorridorChainageCoverage { source: source.to_owned(), distance_range_m: range, state });
        };
        for (window, state) in self.plan.windows.iter().zip(&self.states) {
            append(&window.source, [window.start.distance_m, window.end.distance_m], *state);
        }
        for partition in &self.request.partitions {
            let start = partition.distance_range_m[0].max(self.plan.planned_distance_end_m);
            if start < partition.distance_range_m[1] {
                append(&partition.source,[start,partition.distance_range_m[1]],CorridorCoverageState::Omitted);
            }
        }
        result
    }
}
