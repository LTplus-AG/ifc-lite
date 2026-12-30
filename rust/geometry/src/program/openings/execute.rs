// SPDX-License-Identifier: MPL-2.0
//! Numerical host cuts. A cut runs over an owned host mesh and an immutable
//! classified context; no decoder, source entity or router is an input. Its
//! diagnostics are buffered in request order and published once, by the
//! caller, after the outcome is observed.
use super::effects::{Effect, EffectSet};
use crate::csg::ClippingProcessor;
use crate::router::voids::VoidContext;
use crate::{GeometryRouter, Mesh, Result, TessellationQuality};
use crate::router::voids::layer_adjacency::{LayerFrameGuard, ProvenAxes};
use std::cell::{Cell, RefCell};

/// One host cut's numerical state. Interior mutability is request-owned; no
/// borrow of the effect buffer spans a call into the kernel.
pub(crate) struct Execution {
    pub(crate) tessellation_quality: TessellationQuality,
    layer_axes: Cell<ProvenAxes>,
    effects: RefCell<EffectSet>,
}

/// Lexical ownership of one clipper's kernel evidence: drains the reached
/// failures exactly once on every exit, including an unwind before the
/// ordinary drain point.
pub(crate) struct FailureCapture<'a> {
    execution: &'a Execution,
    clipper: &'a ClippingProcessor,
    id: u32,
}

impl Drop for FailureCapture<'_> {
    fn drop(&mut self) {
        let batch = self.clipper.take_failure_batch();
        if !batch.failures.is_empty() {
            self.execution.push(Effect::Failures(self.id, batch));
        }
    }
}

impl Execution {
    pub(crate) fn new(tessellation_quality: TessellationQuality) -> Self {
        Self {
            tessellation_quality,
            layer_axes: Cell::new(ProvenAxes::default()),
            effects: RefCell::new(EffectSet::default()),
        }
    }

    pub(crate) fn child(&self) -> Self {
        Self {
            tessellation_quality: self.tessellation_quality,
            layer_axes: Cell::new(self.layer_axes.get()),
            effects: RefCell::new(EffectSet::default()),
        }
    }

    pub(crate) fn set_layer_axes(&self, axes: ProvenAxes) { self.layer_axes.set(axes); }
    pub(crate) fn has_proven_layer_axis(&self) -> bool { !self.layer_axes.get().is_empty() }
    pub(crate) fn layer_proven_along(&self, axis: usize) -> bool {
        self.layer_axes.get().aligned_with_cardinal(axis)
    }
    pub(crate) fn enter_layer_frame(&self, frame: &[crate::Vector3<f64>; 3]) -> LayerFrameGuard<'_> {
        LayerFrameGuard::enter(&self.layer_axes, frame)
    }

    pub(crate) fn finish(self) -> EffectSet {
        self.effects.into_inner()
    }

    /// Keep everything an accepted speculative child recorded, in order. A
    /// rejected or unwound child is simply dropped.
    pub(crate) fn accept(&self, child: Self) {
        self.effects.borrow_mut().append(child.finish());
    }

    /// Whether this cut left a failure record.
    pub(crate) fn failed(&self) -> bool {
        self.effects.borrow().has_failures()
    }

    /// Whether an opening cut since `mark` was skipped or left to a fallback,
    /// so that the host may still be whole there. The failure records do not
    /// tell: a kernel rejection need not leave one, and a group that failed
    /// may have been cut one by one since.
    pub(crate) fn gave_up_since(&self, mark: usize) -> bool {
        self.effects.borrow().incomplete_since(mark)
    }

    /// The current end of the effect buffer.
    pub(crate) fn mark(&self) -> usize {
        self.effects.borrow().len()
    }

    /// Remove and return the effects recorded since `mark`.
    pub(crate) fn split_off(&self, mark: usize) -> EffectSet {
        self.effects.borrow_mut().split_off(mark)
    }

    /// Drop everything recorded since `mark`, then restore `kept` after it.
    pub(crate) fn restore(&self, mark: usize, kept: EffectSet) {
        let mut effects = self.effects.borrow_mut();
        effects.truncate(mark);
        effects.append(kept);
    }

    pub(crate) fn capture_failures<'a>(
        &'a self,
        clipper: &'a ClippingProcessor,
        id: u32,
    ) -> FailureCapture<'a> {
        FailureCapture {
            execution: self,
            clipper,
            id,
        }
    }

    fn push(&self, effect: Effect) {
        self.effects.borrow_mut().push(effect);
    }

    pub(crate) fn record_rect_fast(&self, stats: &crate::rect_fast::RectFastStats) {
        self.push(Effect::Rect(*stats));
    }

    pub(crate) fn record_incomplete_cut(&self) {
        self.push(Effect::IncompleteCut);
    }

    pub(crate) fn record_void_consumed_host(&self, id: u32) {
        self.push(Effect::Consumed(id));
    }

    pub(crate) fn record_host_cut_effect(
        &self,
        id: u32,
        before: usize,
        after: usize,
        rectangles: usize,
        bounds: ((f32, f32, f32), (f32, f32, f32)),
    ) {
        self.push(Effect::Cut {
            id,
            before,
            after,
            rectangles,
            bounds,
        });
    }
}

/// A completed numerical cut with its unpublished diagnostics and telemetry.
pub(crate) struct NumericalOutcome {
    result: std::thread::Result<Mesh>,
    effects: EffectSet,
    telemetry: crate::telemetry_transaction::EffectSet,
}

impl NumericalOutcome {
    #[cfg(not(target_arch = "wasm32"))]
    fn complete_cut(&self) -> bool {
        self.result.is_ok() && self.effects.complete_cut()
    }

    /// Accept the geometry and publish once. Only accepted geometry publishes
    /// its cut, rectangle and consumed effects and commits its route
    /// telemetry: a stop reached by the cut keeps only its kernel failures,
    /// and so does an unwind, which then resumes the original panic payload.
    pub(crate) fn publish(self, router: &GeometryRouter) -> Result<Mesh> {
        match self.result {
            Ok(mesh) => match crate::resource::check_current() {
                Ok(()) => {
                    self.effects.publish(router);
                    self.telemetry.commit();
                    Ok(mesh)
                }
                Err(stop) => {
                    self.effects.publish_failures(router);
                    Err(stop.into())
                }
            },
            Err(panic) => {
                self.effects.publish_failures(router);
                std::panic::resume_unwind(panic)
            }
        }
    }

    /// [`Self::publish`] a part of `host`, then count it toward the host's
    /// cut-cache observation: only an accepted part is observed, on the
    /// synchronous and the stepped driver alike.
    pub(crate) fn accept(self, router: &GeometryRouter, host: &ifc_lite_core::DecodedEntity) -> Result<Mesh> {
        self.effects.publish_refusals(router, host);
        #[cfg(not(target_arch = "wasm32"))]
        let complete = self.complete_cut();
        let mesh = self.publish(router)?;
        #[cfg(not(target_arch = "wasm32"))]
        router.observe_cut_part(host.id, || complete);
        Ok(mesh)
    }
}

#[cfg(test)]
pub(crate) fn execute(
    mesh: Mesh, context: &VoidContext, id: u32, quality: TessellationQuality,
) -> NumericalOutcome {
    execute_part(mesh, context, ProvenAxes::default(), id, quality)
}

/// Cut one host part by a classified context. The one place that decides a
/// host was consumed: see the rule inside.
pub(crate) fn execute_part(
    mesh: Mesh, context: &VoidContext, layer_axes: ProvenAxes, id: u32, quality: TessellationQuality,
) -> NumericalOutcome {
    let execution = Execution::new(quality);
    execution.set_layer_axes(layer_axes);
    let (result, telemetry) = crate::telemetry_transaction::capture(|| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let had_triangles = mesh.triangle_count() > 0;
            if !had_triangles || context.is_noop() {
                execution.record_incomplete_cut();
            }
            let measure = (context.rect_opening_count() > 0)
                .then(|| CutMeasure::new(&mesh));
            let cut = execution.cut_original_host(mesh, context, id);
            if let Some(measure) = measure.filter(|_| execution.effects.borrow().attempted_rectangular_cut()) {
                let unchanged = measure.is_some_and(|before| before.matches(&cut));
                execution.push(Effect::MeasuredRectangularCut(id, unchanged));
            }
            // Every path that can empty a host (analytic rectangle, 2D,
            // prism, engulf) does so only when the openings' union covers
            // it; the kernel paths refuse an empty result. So an empty cut
            // of a host that had triangles is the consumed answer, and the
            // element keeps it instead of re-rendering the host uncut.
            if had_triangles && cut.triangle_count() == 0 {
                execution.record_void_consumed_host(id);
            }
            cut
        }))
    });
    NumericalOutcome {
        result,
        effects: execution.finish(),
        telemetry,
    }
}

struct CutMeasure {
    area: f64,
    volume: f64,
    reference: [f64; 3],
    origin: [f64; 3],
}

impl CutMeasure {
    fn new(mesh: &Mesh) -> Option<Self> {
        use crate::mesh_check::{signed_volume_about, surface_area, volume_reference};
        let area = surface_area(mesh)?;
        let reference = volume_reference(mesh);
        let volume = signed_volume_about(mesh, &reference).abs();
        (area > 0.0 && volume.is_finite()).then_some(Self {
            area, volume, reference, origin: mesh.origin,
        })
    }

    fn matches(&self, mesh: &Mesh) -> bool {
        use crate::mesh_check::{signed_volume_about, surface_area};
        // Allow small geometric changes from placement and cut cleanup.
        const RELATIVE_TOLERANCE: f64 = 1.0e-3;
        let within_tolerance = |before: f64, after: f64| {
            (before - after).abs() <= before * RELATIVE_TOLERANCE
        };
        let Some(area) = surface_area(mesh) else { return false };
        if !within_tolerance(self.area, area) {
            return false;
        }
        // Reuse the same world reference in the result's frame. This keeps the
        // contribution of an untouched open face stable if the bounds shrink.
        let reference = std::array::from_fn(|axis| {
            self.reference[axis] + (self.origin[axis] - mesh.origin[axis])
        });
        within_tolerance(self.volume, signed_volume_about(mesh, &reference).abs())
    }
}

#[cfg(test)]
#[path = "execute_tests.rs"]
mod tests;

#[cfg(test)]
mod refusal_tests {
    use super::tests::{assert_failure_once, capped, capped_fixture, ID};
    use super::{execute, Execution, NumericalOutcome};
    use crate::kernel::budget;
    use crate::{GeometryRouter, TessellationQuality};

    /// Publish after leaving the budget scope. The cause must travel with the cut.
    fn named_limits(outcome: NumericalOutcome) -> Vec<crate::BudgetRefusal> {
        let router = GeometryRouter::new();
        let mut decoder = ifc_lite_core::EntityDecoder::new("#91109=IFCWALL('wall',$,$,$,$,$,$,$,$);");
        let wall = decoder.decode_by_id(ID).unwrap();
        outcome.accept(&router, &wall).unwrap();
        assert_failure_once(&router);
        let (total, entries) = router.take_budget_refusal_report();
        assert_eq!(total, entries.len() as u64);
        assert_eq!(router.take_budget_refusal_report(), (0, Vec::new()));
        entries
    }

    /// Capture the opening that actually crosses the threshold, separately
    /// from the next cut that observes an already exhausted element.
    fn near_cap_refusal() -> NumericalOutcome {
        use crate::csg::{ClippingProcessor, GroupCut, GroupReject};
        use crate::kernel::mesh_bridge::opening_policy_witness_7024;

        let execution = Execution::new(TessellationQuality::default());
        let clipper = ClippingProcessor::new();
        let (plate, cutter) = opening_policy_witness_7024();
        let (result, telemetry) = crate::telemetry_transaction::capture(|| {
            let _capture = execution.capture_failures(&clipper, ID);
            assert!(matches!(
                clipper.subtract_mesh(&plate, &cutter),
                GroupCut::Rejected(GroupReject::BudgetTripped)
            ));
            Ok(plate)
        });
        NumericalOutcome { result, effects: execution.finish(), telemetry }
    }

    #[test]
    fn issue_15111_per_cut_refusal_survives_a_fresh_operation_budget() {
        use crate::kernel::budget::incidence_work::{self, OP_LIMIT};
        let (refused, demand) = incidence_work::with_limit(0, || {
            let refused = near_cap_refusal();
            let demand = incidence_work::refusal().unwrap().reached;
            budget::begin();
            assert!(incidence_work::refusal().is_none());
            (refused, demand)
        });
        assert!(demand > 0 && demand <= OP_LIMIT);
        let limits = named_limits(refused);
        let [limit] = &limits[..] else { panic!("expected one cut refusal: {limits:?}") };
        assert_eq!(limit.budget, "incidence work per cut");
        assert_eq!((limit.limit, limit.reached), (0, demand));
        assert_eq!((limit.source_id, limit.product_id), (ID, Some(ID)));
    }

    #[test]
    fn issue_15111_a_cut_out_of_incidence_work_names_that_limit_and_its_host() {
        use crate::kernel::budget::incidence_work::{self, ELEMENT_LIMIT, OP_LIMIT};

        // Model the last openings of #15111. Earlier operations used exactly
        // the element allowance. The near-cap cut from #7024 is the first to
        // exceed it. Its own allowance is fresh, as is the next opening's.
        let (host, context) = capped_fixture();
        let (first, outcome, reached) = {
            let _element = budget::enter_element();
            for _ in 0..ELEMENT_LIMIT / OP_LIMIT {
                budget::begin();
                incidence_work::spend(OP_LIMIT as usize).unwrap();
            }
            assert_eq!(incidence_work::refusal(), None, "exactly at the limit");
            let first = near_cap_refusal();
            let reached = incidence_work::refusal().expect("near-cap incidence work").reached;
            assert!(reached > ELEMENT_LIMIT);
            (first, execute(host, &context, ID, TessellationQuality::default()), reached)
        };
        let limits = named_limits(first);
        assert_eq!(named_limits(outcome), limits, "later openings retain the first refused demand");
        let [limit] = &limits[..] else { panic!("one named limit: {limits:?}") };
        assert_eq!(limit.budget, "incidence work per element");
        assert_eq!(u64::from(limit.limit), ELEMENT_LIMIT);
        assert_eq!(limit.reached, reached);
        assert_eq!((limit.source_id, limit.product_id), (ID, Some(ID)));
        assert_eq!(limit.product_type.as_deref(), Some("IfcWall"));
        assert_eq!(limit.global_id.as_deref(), Some("wall"));
    }

    #[test]
    fn issue_15111_a_cut_stopped_by_another_limit_is_not_put_down_to_incidence_work() {
        let (host, context) = capped_fixture();
        let outcome = capped(|| execute(host, &context, ID, TessellationQuality::default()));
        assert_eq!(named_limits(outcome), []);
    }
}
