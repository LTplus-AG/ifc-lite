// SPDX-License-Identifier: MPL-2.0
//! A host's requested opening occurrences, classified one at a time. Each
//! occurrence owns its body parts and probe results; per-item probes run as
//! child controls and every classification decision is a numerical packet.
use super::requests::{OpeningReady, OpeningReply, OpeningSource};
use super::{protocol, source_option, HostBounds, OpeningOutput, OpeningPoll};
use crate::program::opening::{OpeningBounds, OpeningChild, OpeningProgram};
use crate::router::voids::geom::{bounds_are_the_box, signed_permutation_map};
use crate::router::voids::CutterKind;
use crate::router::OpeningDiagnostic;
use crate::{GeometryRouter, Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix3;
use crate::router::voids::{aligned_bodies::AlignedOpening, probe::RectProbe, RectParam};
use std::sync::Arc;
use std::cell::OnceCell;
use std::collections::VecDeque;

pub(crate) struct Classifier<'a> {
    host: &'a DecodedEntity,
    wall_boxes: OnceCell<Option<(Arc<[RectParam]>, bool)>>,
    ids: Ids<'a>,
    /// QUIET mode (`false`) is a full no-op for statistics and diagnostics: a
    /// residual subset of an already classified host must not count twice.
    recording: bool,
    requested: u32,
    current: Option<Occurrence>,
    probe: Option<OpeningProgram>,
    phase: Phase,
    next: Option<OpeningPoll>,
    output: Vec<CutterKind>,
    diagnostic: Vec<OpeningDiagnostic>,
    /// Requested id and vertex count attributed to the running decisions.
    decision: (u32, usize),
    pub(super) host_bounds: Option<HostBounds>,
}

/// The requested ids: the gateway's borrowed list, or a residual subset the
/// planar capture collected for its quiet pass.
enum Ids<'a> {
    Borrowed(std::slice::Iter<'a, u32>),
    Owned(std::vec::IntoIter<u32>),
}

impl Ids<'_> {
    fn next(&mut self) -> Option<u32> {
        match self {
            Self::Borrowed(ids) => ids.next().copied(),
            Self::Owned(ids) => ids.next(),
        }
    }
}

#[derive(Clone, Copy)]
enum Phase {
    Decode,
    Body,
    Bounds,
    Fallback,
    ItemMeshes,
    Classify,
    Finished,
    Waiting,
}

/// One requested occurrence. Diagnostics name the REQUESTED id, never the id
/// of whatever entity a compatibility cache returned for it.
struct Occurrence {
    requested_id: u32,
    entity: DecodedEntity,
    parts: VecDeque<Mesh>,
    bounds: OpeningBounds,
    meshes: Vec<Mesh>,
    aligned_wall_opening: Option<AlignedOpening>,
    triangles: usize,
    vertices: usize,
}

impl<'a> Classifier<'a> {
    pub(super) fn new(host: &'a DecodedEntity, ids: &'a [u32], recording: bool) -> Self {
        Self::with_ids(host, Ids::Borrowed(ids.iter()), ids.len(), recording)
    }

    /// A QUIET pass over owned residual ids.
    pub(super) fn residual(host: &'a DecodedEntity, ids: Vec<u32>) -> Self {
        let count = ids.len();
        Self::with_ids(host, Ids::Owned(ids.into_iter()), count, false)
    }

    fn with_ids(host: &'a DecodedEntity, ids: Ids<'a>, count: usize, recording: bool) -> Self {
        Self {
            host,
            wall_boxes: OnceCell::new(),
            ids,
            recording,
            requested: 0,
            current: None,
            probe: None,
            phase: Phase::Decode,
            next: None,
            output: Vec::new(),
            diagnostic: if recording { Vec::with_capacity(count) } else { Vec::new() },
            decision: (0, 0),
            host_bounds: None,
        }
    }

    pub(super) fn poll(&mut self) -> OpeningPoll {
        loop {
            if let Some(next) = self.next.take() {
                return next;
            }
            if let Some(probe) = &mut self.probe {
                match probe.poll() {
                    OpeningPoll::Complete(output) => {
                        self.probe = None;
                        if let Err(error) = self.child_complete(output) {
                            self.fail(error);
                        }
                        continue;
                    }
                    poll => return poll,
                }
            }
            let phase = std::mem::replace(&mut self.phase, Phase::Waiting);
            match phase {
                Phase::Decode => {
                    let Some(id) = self.ids.next() else {
                        return OpeningPoll::Ready(OpeningReady::FinishClassifier {
                            output: std::mem::take(&mut self.output),
                            diagnostic: std::mem::take(&mut self.diagnostic),
                        });
                    };
                    self.requested = id;
                    return OpeningPoll::Source(OpeningSource::Decode);
                }
                Phase::Body => return OpeningPoll::Geometry,
                Phase::Bounds | Phase::Fallback => {
                    self.phase = phase;
                    self.probe = Some(OpeningProgram::new(false));
                }
                Phase::ItemMeshes => {
                    self.phase = phase;
                    self.probe = Some(OpeningProgram::new(true));
                }
                Phase::Classify => {
                    let Some(current) = self.current.take() else {
                        return OpeningPoll::Complete(Err(protocol("classifier occurrence")));
                    };
                    self.decision = (current.requested_id, current.vertices);
                    let decisions = super::decision::classify(
                        current.parts, current.bounds, current.meshes, current.aligned_wall_opening,
                    );
                    return OpeningPoll::Ready(OpeningReady::Decision(decisions));
                }
                Phase::Finished => {
                    let output = std::mem::take(&mut self.output);
                    return OpeningPoll::Complete(Ok(OpeningOutput::Classified(output)));
                }
                Phase::Waiting => {
                    return OpeningPoll::Complete(Err(protocol("classifier reply pending")))
                }
            }
        }
    }

    fn fail(&mut self, error: crate::Error) {
        self.phase = Phase::Waiting;
        self.next = Some(OpeningPoll::Complete(Err(error)));
    }

    pub(super) fn source(
        &self,
        source: OpeningSource,
        router: &GeometryRouter,
        decoder: &mut EntityDecoder,
    ) -> OpeningReply {
        match (&self.probe, &self.current, source) {
            (Some(probe), Some(current), _) => probe.source(&current.entity, source, router, decoder),
            (None, Some(current), OpeningSource::AlignedWallOpening) => {
                // Compare authored f64 box axes. Even independent turns below the
                // mesher's near-axis threshold must retain their established cut.
                let wall = self.wall_boxes.get_or_init(|| {
                    let (items, whole) = router.probe_rect_items(self.host, decoder, RectProbe::Alignment)?;
                    let axes = items.first()?.r;
                    let split = whole && items.len() == 2 && !items[0].intersects_interior(&items[1]);
                    items.iter().all(|item| shares_axes(&axes, &item.r)).then(|| (Arc::from(items), split))
                });
                let aligned = wall.as_ref().and_then(|(hosts, split)| {
                    let (items, whole) = router.probe_rect_items(&current.entity, decoder, RectProbe::Alignment)?;
                    (items.len() == current.meshes.len() && items.iter().all(|item| shares_axes(&hosts[0].r, &item.r)))
                        .then(|| AlignedOpening { hosts: Arc::clone(hosts), openings: items.into_iter(), partition: *split && whole })
                });
                OpeningReply::AlignedWallOpening(aligned)
            }
            (None, _, OpeningSource::Decode) => {
                OpeningReply::Decoded(decoder.decode_by_id(self.requested).map_err(Into::into))
            }
            _ => OpeningReply::Refused(protocol("classifier source")),
        }
    }

    /// A probe's item child, or the occurrence's merged body: its product
    /// program. The cutter is kept in WHATEVER frame the product pipeline
    /// gives it (world, or the opening's own local frame on wasm); an opening
    /// whose items lie >= 1 km apart is several frame parts (#6349).
    pub(super) fn child(&self, router: &GeometryRouter) -> Result<OpeningChild<'_>> {
        match (&self.probe, &self.current) {
            (Some(probe), _) => probe.child(router),
            (None, Some(current)) => Ok(OpeningChild::body(&current.entity)),
            (None, None) => Err(protocol("classifier child")),
        }
    }

    pub(super) fn resume(&mut self, reply: OpeningReply, router: &GeometryRouter) {
        if let Some(probe) = &mut self.probe {
            return probe.resume(reply);
        }
        if let Err(error) = self.accept(reply, router) {
            self.fail(error);
        }
    }

    fn current(&mut self) -> Result<&mut Occurrence> {
        self.current.as_mut().ok_or_else(|| protocol("classifier occurrence"))
    }

    fn accept(&mut self, reply: OpeningReply, router: &GeometryRouter) -> Result<()> {
        match reply {
            // An undecodable id or a failed body skips only this occurrence,
            // and is recorded as unmeshable (ROUTER-37).
            OpeningReply::Decoded(reply) => match source_option(reply)? {
                Some(entity) => {
                    self.current = Some(Occurrence {
                        requested_id: self.requested,
                        entity,
                        parts: VecDeque::new(),
                        bounds: Vec::new(),
                        meshes: Vec::new(),
                        aligned_wall_opening: None,
                        triangles: 0,
                        vertices: 0,
                    });
                    self.phase = Phase::Body;
                }
                None => {
                    self.current = None;
                    self.unmeshable(router);
                }
            },
            OpeningReply::Parts(reply) => match source_option(reply)? {
                Some(parts) => self.next = Some(OpeningPoll::Ready(OpeningReady::Metrics(parts))),
                None => self.unmeshable(router),
            },
            OpeningReply::Metrics(parts, triangles, vertices) => {
                if parts.is_empty() {
                    self.unmeshable(router);
                    return Ok(());
                }
                if super::lies_outside(self.host_bounds, &parts) {
                    self.skip();
                    return Ok(());
                }
                let current = self.current()?;
                current.parts = parts;
                current.triangles = triangles;
                current.vertices = vertices;
                // Per-item bounds are probed up front for every occurrence.
                self.phase = Phase::Bounds;
            }
            OpeningReply::BoundsDecision(bounds, separable) => {
                let current = self.current()?;
                current.bounds = bounds;
                // A high-triangle single-body opening (circular / arched /
                // faceted sweep) carries a per-part AABB fallback (#635).
                self.phase = if current.triangles > 100 && !separable {
                    Phase::Fallback
                } else if !current.bounds.is_empty() {
                    Phase::ItemMeshes
                } else {
                    Phase::Classify
                };
            }
            OpeningReply::AlignedWallOpening(aligned) => {
                self.current()?.aligned_wall_opening = aligned;
                self.phase = Phase::Classify;
            }
            OpeningReply::Fallback(opening) => {
                let current = self.current()?;
                let (id, vertices, done) = (current.requested_id, current.vertices, current.parts.is_empty());
                self.publish(opening, id, vertices, router);
                if done {
                    self.skip();
                } else {
                    self.phase = Phase::Fallback;
                }
            }
            OpeningReply::Decision(decisions, Some(opening)) => {
                let (id, vertices) = self.decision;
                self.publish(opening, id, vertices, router);
                self.next = Some(OpeningPoll::Ready(OpeningReady::Decision(decisions)));
            }
            OpeningReply::Decision(_, None) => self.phase = Phase::Decode,
            OpeningReply::ClassifierFinished(output, diagnostic) => {
                // Published once per completed host; an interrupted host is not.
                // `host.ifc_type` displays as its STEP name.
                if self.recording && !diagnostic.is_empty() {
                    let host_type = format!("{}", self.host.ifc_type);
                    router.record_host_opening_diagnostic(self.host.id, &host_type, diagnostic);
                }
                self.output = output;
                self.phase = Phase::Finished;
            }
            OpeningReply::Refused(error) => return Err(error),
            _ => return Err(protocol("classifier reply")),
        }
        Ok(())
    }

    fn skip(&mut self) {
        self.current = None;
        self.phase = Phase::Decode;
    }

    /// Skip an occurrence that yields no cutter and, when recording, count it
    /// once per router as a dropped item keyed by the opening's type. An id
    /// that never decoded has no type of its own; it is keyed by the declared
    /// type of `IfcRelVoidsElement.RelatedOpeningElement`.
    fn unmeshable(&mut self, router: &GeometryRouter) {
        if self.recording {
            let ifc_type = match &self.current {
                Some(current) => current.entity.ifc_type.clone(),
                None => IfcType::IfcFeatureElementSubtraction,
            };
            router.record_unmeshable_opening(self.requested, ifc_type);
        }
        self.skip();
    }

    /// Bump the aggregate counter and push the per-host line together.
    fn publish(&mut self, opening: CutterKind, id: u32, vertices: usize, router: &GeometryRouter) {
        if self.recording {
            let (counter, kind) = super::decision::kind(&opening);
            router.bump_classification(counter);
            self.diagnostic.push(OpeningDiagnostic { opening_id: id, kind, vertex_count: vertices });
        }
        self.output.push(opening);
    }

    /// A probe child completed; an ordinary probe failure reads as empty,
    /// exactly as the compatibility probes' `unwrap_or_default` did.
    fn child_complete(&mut self, output: Result<OpeningOutput>) -> Result<()> {
        let output = source_option(output)?;
        let phase = std::mem::replace(&mut self.phase, Phase::Waiting);
        match (phase, output) {
            (Phase::Bounds, output) => {
                let bounds = probe_bounds(output)?;
                self.next = Some(OpeningPoll::Ready(OpeningReady::BoundsDecision(bounds)));
            }
            (Phase::Fallback, output) => {
                let bounds = probe_bounds(output)?;
                let mesh = self.current()?.parts.pop_front().ok_or_else(|| protocol("fallback part"))?;
                self.next = Some(OpeningPoll::Ready(OpeningReady::Fallback { mesh, bounds }));
            }
            (Phase::ItemMeshes, output) => {
                let meshes = match output {
                    Some(OpeningOutput::Meshes(meshes)) => meshes,
                    None => Vec::new(),
                    Some(_) => return Err(protocol("opening meshes output")),
                };
                let wall = self.host.ifc_type.is_subtype_of(IfcType::IfcWall);
                let current = self.current()?;
                let check_axes = wall
                    && meshes.len() == current.bounds.len()
                    && meshes.iter().any(|m| !bounds_are_the_box(m));
                current.meshes = meshes;
                if check_axes {
                    self.next = Some(OpeningPoll::Source(OpeningSource::AlignedWallOpening));
                } else {
                    self.phase = Phase::Classify;
                }
            }
            _ => return Err(protocol("classifier child continuation")),
        }
        Ok(())
    }
}

// Authored axes can be composed in a different order in the two placements.
fn shares_axes(a: &Matrix3<f64>, b: &Matrix3<f64>) -> bool {
    signed_permutation_map(&(a.transpose() * b), crate::math::tol::WALL_OPENING_AXIS_EPS).is_some()
}

fn probe_bounds(output: Option<OpeningOutput>) -> Result<OpeningBounds> {
    match output {
        Some(OpeningOutput::Bounds(bounds)) => Ok(bounds),
        None => Ok(Vec::new()),
        Some(_) => Err(protocol("opening bounds output")),
    }
}
