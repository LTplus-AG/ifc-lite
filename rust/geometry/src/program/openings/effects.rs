// SPDX-License-Identifier: MPL-2.0
//! Ordered, consuming publication of one host cut's diagnostics. A
//! speculative child owns its own set and reaches its parent only on accept.
use crate::csg::FailureBatch;
use crate::rect_fast::RectFastStats;
use crate::GeometryRouter;
use ifc_lite_core::DecodedEntity;

type Bounds = ((f32, f32, f32), (f32, f32, f32));

pub(crate) enum Effect {
    Rect(RectFastStats),
    /// One drained kernel batch: the host summary, then the failures.
    Failures(u32, FailureBatch),
    Consumed(u32),
    IncompleteCut,
    MeasuredRectangularCut(u32, bool),
    // A verdict about the returned mesh, not evidence from a kernel attempt.
    // Neither effect survives cancellation or unwind.
    ImpossibleOpeningVolume(u32),
    UncheckedOpeningVolume,
    /// Like the cut, this cap belongs only to the accepted attempt.
    ExactVolumeCap { openings: usize, boxes: f64, solids: f64 },
    Cut {
        id: u32,
        before: usize,
        after: usize,
        rectangles: usize,
        bounds: Bounds,
    },
}

#[derive(Default)]
pub(crate) struct EffectSet(Vec<Effect>);

impl EffectSet {
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn complete_cut(&self) -> bool {
        !self.0.iter().any(|effect| matches!(effect,
            Effect::Failures(..) | Effect::IncompleteCut | Effect::ImpossibleOpeningVolume(_)
        ))
    }

    pub(crate) fn has_failures(&self) -> bool {
        self.0.iter().any(|effect| matches!(effect, Effect::Failures(..)))
    }

    pub(crate) fn incomplete_since(&self, mark: usize) -> bool {
        self.0.iter().skip(mark).any(|effect| matches!(effect, Effect::IncompleteCut))
    }

    /// An exact residual cannot cap the work already done by a planar,
    /// sealed or prism prefix. Those routes remove openings from the input.
    pub(crate) fn exact_volume_cap(&self, total: usize) -> Option<(f64, f64)> {
        self.0.iter().find_map(|effect| match *effect {
            Effect::ExactVolumeCap { openings, boxes, solids } if openings == total => Some((boxes, solids)),
            _ => None,
        })
    }

    pub(crate) fn attempted_rectangular_cut(&self) -> bool {
        self.0.iter().any(|effect| matches!(effect, Effect::Cut { rectangles, .. } if *rectangles > 0))
    }

    pub(crate) fn push(&mut self, effect: Effect) {
        self.0.push(effect);
    }

    pub(crate) fn append(&mut self, mut child: Self) {
        self.0.append(&mut child.0);
    }

    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }

    /// The effects recorded after `mark`, removed from this set.
    pub(crate) fn split_off(&mut self, mark: usize) -> Self {
        Self(self.0.split_off(mark.min(self.0.len())))
    }

    pub(crate) fn truncate(&mut self, mark: usize) {
        self.0.truncate(mark);
    }

    /// Reached kernel failures stay evidence when the geometry cannot be
    /// accepted; every other effect of the rejected host is dropped.
    pub(crate) fn failures_only(mut self) -> Self {
        self.0
            .retain(|effect| matches!(effect, Effect::Failures(..)));
        self
    }

    pub(crate) fn publish_failures(self, router: &GeometryRouter) {
        self.failures_only().publish(router);
    }

    pub(crate) fn append_failures(&mut self, trial: Self) {
        self.append(trial.failures_only());
    }

    /// Name the work limits that refused cuts of `host`. They are evidence
    /// like the failures: an unaccepted result does not take them back.
    pub(crate) fn publish_refusals(&self, router: &GeometryRouter, host: &DecodedEntity) {
        for effect in &self.0 {
            let Effect::Failures(id, batch) = effect else { continue };
            for (_, refusal) in &batch.refusals {
                let limit = u32::try_from(refusal.limit).unwrap_or(u32::MAX);
                router.record_budget_refusal(*id, refusal.budget, limit, refusal.reached, Some(host));
            }
        }
    }

    pub(crate) fn publish(self, router: &GeometryRouter) {
        for effect in self.0 {
            match effect {
                Effect::Rect(stats) => router.record_rect_fast(&stats),
                Effect::Failures(id, batch) => {
                    router.record_host_failure_summary(id, &batch.failures);
                    router.record_csg_failures(id, batch.failures);
                }
                Effect::UncheckedOpeningVolume => router.record_unchecked_opening_volume(),
                Effect::ImpossibleOpeningVolume(id) => {
                    let failure = crate::BoolFailure::new(
                        crate::BoolOp::Difference, crate::BoolFailureReason::opening_volume(),
                    );
                    router.record_host_failure_summary(id, std::slice::from_ref(&failure));
                    router.record_csg_failures(id, vec![failure]);
                }
                Effect::IncompleteCut | Effect::ExactVolumeCap { .. } => {}
                Effect::Consumed(id) => router.record_void_consumed_host(id),
                Effect::MeasuredRectangularCut(id, unchanged) => router.record_rectangular_cut_measure(id, unchanged),
                Effect::Cut {
                    id,
                    before,
                    after,
                    rectangles,
                    bounds,
                } => router.record_host_cut_effect(id, before, after, rectangles, bounds),
            }
        }
    }
}
