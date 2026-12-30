// SPDX-License-Identifier: MPL-2.0
//! One voided host: its product walk under boolean-operand hygiene, its void
//! context captured once by the owned host-opening control, then each host
//! part (or sub-mesh) cut by an owned numerical execution whose diagnostics
//! publish at accept, in part order.
//!
//! The host is cut in the frame of its placement chain's root ([`CutFrame`]):
//! host and openings resolve relative to that root, and the finished cut is
//! placed into the world by it. The cut therefore does not depend on where
//! the whole model sits. A host whose chain has no root that moves anything,
//! or whose geometry arrived placed, is cut where it is. Classifying once per host
//! (not per sub-mesh) keeps a multi-layer wall with windows from re-running
//! every opening's product pipeline per layer.
use super::inner::{ProgramError, ProgramStage};
use super::product::{ProductControl, ProductOutput, ProductReply};
use crate::program::openings::execute::{execute_part, NumericalOutcome};
use crate::program::openings::requests::OpeningReply;
use crate::program::openings::{protocol, OpeningControl, OpeningOutput, OpeningPoll};
use crate::router::processing::SourceHygiene;
use crate::router::transforms::cut_frame::CutFrame;
use crate::router::voids::{hygiene::clean_void_output, layer_adjacency::ProvenAxes};
use crate::{GeometryRouter, Mesh, Result, styled_parts::{CutQueue, StyledParts}};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

mod frame;
use frame::HostCut;

/// The cut host geometry: merged frame parts are cut in place; voided
/// sub-meshes are collected anew, keeping only non-empty ones.
enum Parts {
    Merged { parts: Vec<Mesh>, next: usize },
    Styled(CutQueue),
}

enum Cutting {
    /// Cut the current part by the context with its pre-cut layer proof.
    Cut(Mesh, ProvenAxes),
    /// Clean the slivers the cut can introduce at opening seams.
    Clean(Mesh),
    Taken,
}

enum Phase<'a> {
    Host(ProductControl<'a>, &'a [u32]),
    /// The host-opening control is boxed: at ~4.5 KiB inline it alone would
    /// exceed the program's 4 KiB ceiling and grow every item program. It
    /// is one allocation per voided host, after its walk completed.
    Openings { control: Box<OpeningControl<'a>>, poll: Option<OpeningPoll>, hosts: ProductOutput },
    /// `id` is the current part's geometry id (styled only).
    /// The context is boxed with the control: it would otherwise size every program.
    Cuts { context: Box<HostCut>, parts: Parts, id: u32, step: Cutting },
    Complete(Result<ProductOutput>),
    Taken,
}

pub(super) enum VoidReply {
    Host(ProductReply),
    Opening(OpeningReply),
    Cut(NumericalOutcome),
    Cleaned(Mesh),
}

impl VoidReply {
    pub(super) fn tag(&self) -> u8 {
        match self {
            Self::Host(reply) => reply.tag(),
            Self::Opening(_) => 64,
            Self::Cut(_) => 65,
            Self::Cleaned(_) => 66,
        }
    }
}

pub(super) struct VoidControl<'a> {
    host: &'a DecodedEntity,
    styled: bool,
    phase: Phase<'a>,
    frame: CutFrame,
    /// The world bounds of the part being cut, for its diagnostic.
    part_bounds: Option<((f32, f32, f32), (f32, f32, f32))>,
}

impl<'a> VoidControl<'a> {
    /// `host`'s frame parts cut by the openings `ids`. With no openings it
    /// is the host's plain product walk, under output hygiene.
    pub(super) fn merged(host: &'a DecodedEntity, ids: &'a [u32]) -> Self {
        let hygiene = if ids.is_empty() { SourceHygiene::Watertight } else { SourceHygiene::BooleanOperand };
        let product = ProductControl::merged(host, hygiene);
        Self { host, styled: false, phase: Phase::Host(product, ids), frame: CutFrame::Unchosen, part_bounds: None }
    }

    /// `host`'s per-item sub-meshes cut by the openings `ids`, or its uncut
    /// `layered` slices when the uncut layer attempt sliced it. A voided
    /// occurrence materializes its cut geometry (#1623 don't-bake off) with
    /// no texture index (#1781: a cut rebuilds vertices, orphaning UVs).
    pub(super) fn styled(host: &'a DecodedEntity, ids: &'a [u32], layered: Option<StyledParts>) -> Self {
        let phase = match layered {
            Some(sub_meshes) => hosts_complete(host, ids, Ok(ProductOutput::Styled(sub_meshes))),
            None => Phase::Host(frame::host_walk(host, true), ids),
        };
        Self { host, styled: true, phase, frame: CutFrame::Unchosen, part_bounds: None }
    }

    pub(super) fn stage(&self) -> std::result::Result<Option<ProgramStage>, ProgramError> {
        Ok(match &self.phase {
            Phase::Host(product, _) => return product.stage(),
            Phase::Openings { poll: Some(OpeningPoll::Ready(_)), .. } => Some(ProgramStage::Numerical),
            // A source admission, or a reached item's canonical child run.
            Phase::Openings { poll: Some(_), .. } => Some(ProgramStage::Source),
            Phase::Cuts { step: Cutting::Cut(..) | Cutting::Clean(_), .. } => Some(ProgramStage::Numerical),
            Phase::Complete(_) => None,
            Phase::Openings { poll: None, .. } | Phase::Cuts { .. } | Phase::Taken => {
                return Err(ProgramError::Outstanding)
            }
        })
    }

    pub(super) fn execute(&mut self, router: &GeometryRouter, decoder: &mut EntityDecoder)
        -> std::result::Result<VoidReply, ProgramError> {
        self.choose_frame(router, decoder);
        let _frame = self.frame.enter(router);
        let id = self.host.id;
        let styled = self.styled;
        match &mut self.phase {
            Phase::Host(product, _) => product.execute(router, decoder).map(VoidReply::Host),
            Phase::Openings { control, poll, .. } => Ok(VoidReply::Opening(match poll.take() {
                Some(OpeningPoll::Source(source)) => control.source(source, router, decoder),
                Some(OpeningPoll::Ready(ready)) => ready.execute(),
                Some(OpeningPoll::Geometry) => {
                    OpeningReply::Parts(control.child(router).and_then(|child| child.run(router, decoder)))
                }
                _ => return Err(ProgramError::StaleRequest),
            })),
            Phase::Cuts { context, step, .. } => match std::mem::replace(step, Cutting::Taken) {
                Cutting::Cut(mesh, layered) => {
                    self.part_bounds = self.frame.outer_bounds(&mesh);
                    Ok(VoidReply::Cut(execute_part(mesh, &context.voids, layered, id, router.tessellation_quality())))
                }
                Cutting::Clean(mut mesh) => {
                    clean_cut(&mut mesh, styled);
                    Ok(VoidReply::Cleaned(mesh))
                }
                Cutting::Taken => Err(ProgramError::StaleRequest),
            },
            Phase::Complete(_) | Phase::Taken => Err(ProgramError::StaleRequest),
        }
    }

    pub(super) fn accept(&mut self, reply: VoidReply, router: &GeometryRouter) {
        let frame = self.frame.enter(router);
        self.accept_in_frame(reply, router);
        drop(frame);
        self.place(router);
    }

    fn accept_in_frame(&mut self, reply: VoidReply, router: &GeometryRouter) {
        let (host_id, part_bounds) = (self.host.id, self.part_bounds.take());
        let restate = part_bounds.map(|bounds| (bounds, router.recorded_host_bounds(host_id)));
        let phase = std::mem::replace(&mut self.phase, Phase::Taken);
        self.phase = match (phase, reply) {
            (Phase::Host(mut product, ids), VoidReply::Host(reply)) => {
                product.accept(reply, router);
                match product.take_result() {
                    None => Phase::Host(product, ids),
                    Some(result) => self.hosts_walked(ids, result),
                }
            }
            (Phase::Openings { mut control, hosts, .. }, VoidReply::Opening(reply)) => {
                control.resume(reply, router);
                poll_openings(control, hosts)
            }
            // Accept the geometry and publish its diagnostics once; a stop
            // keeps only the reached kernel failures, an unwind resumes.
            (Phase::Cuts { context, parts, id, .. }, VoidReply::Cut(outcome)) => match outcome.accept(router, self.host) {
                Ok(mesh) => {
                    if let Some((bounds, recorded)) = restate {
                        router.restate_host_bounds(host_id, recorded, bounds);
                    }
                    Phase::Cuts { context, parts, id, step: Cutting::Clean(mesh) }
                }
                Err(error) => Phase::Complete(Err(error)),
            },
            (Phase::Cuts { context, parts, id, .. }, VoidReply::Cleaned(mesh)) => {
                next_cut(context, parts, id, mesh)
            }
            // Payload validation precedes acceptance; a mismatch cannot reach here.
            (phase, _) => phase,
        };
    }

    /// Run the voided host to completion against one router and decoder: the
    /// synchronous driver. The host walk runs in place, the void context is
    /// captured by the opening control's own polled loop, and each part is
    /// cut and cleaned in turn, with no phase or reply moved per step.
    pub(super) fn run(&mut self, router: &GeometryRouter, decoder: &mut EntityDecoder)
        -> std::result::Result<(), ProgramError> {
        // A host that outgrows its root frame comes back unwalked, once.
        loop {
            self.choose_frame(router, decoder);
            let frame = self.frame.enter(router);
            self.run_in_frame(router, decoder)?;
            drop(frame);
            if !matches!(self.phase, Phase::Host(..)) {
                break;
            }
        }
        self.place(router);
        Ok(())
    }

    fn run_in_frame(&mut self, router: &GeometryRouter, decoder: &mut EntityDecoder)
        -> std::result::Result<(), ProgramError> {
        let (id, styled) = (self.host.id, self.styled);
        // A step the stepped driver still holds is refused with the phase intact.
        if matches!(self.phase, Phase::Openings { poll: None, .. } | Phase::Cuts { step: Cutting::Clean(_) | Cutting::Taken, .. }) {
            return Err(ProgramError::StaleRequest);
        }
        if let Phase::Host(product, _) = &mut self.phase {
            product.run(router, decoder)?;
            let result = product.take_result().ok_or(ProgramError::Outstanding)?;
            let Phase::Host(_, ids) = std::mem::replace(&mut self.phase, Phase::Taken) else {
                return Err(ProgramError::StaleRequest);
            };
            self.phase = self.hosts_walked(ids, result);
            if matches!(self.phase, Phase::Host(..)) {
                return Ok(());
            }
        }
        if matches!(self.phase, Phase::Openings { .. }) {
            let Phase::Openings { mut control, mut poll, hosts } = std::mem::replace(&mut self.phase, Phase::Taken)
            else {
                return Err(ProgramError::StaleRequest);
            };
            let owner = decoder.execution_identity();
            self.phase = loop {
                let reply = match poll.take() {
                    Some(OpeningPoll::Source(source)) => control.source(source, router, decoder),
                    Some(OpeningPoll::Ready(ready)) => ready.execute(),
                    Some(OpeningPoll::Geometry) => {
                        OpeningReply::Parts(control.child(router).and_then(|child| child.run(router, decoder)))
                    }
                    _ => return Err(ProgramError::StaleRequest),
                };
                // As the stepped `execute`: a replaced decoder refuses before the reply publishes.
                if !owner.same_instance(&decoder.execution_identity()) { return Err(ProgramError::WrongOwner); }
                control.resume(reply, router);
                if let Err(stop) = crate::resource::check_current() {
                    break Phase::Complete(Err(stop.into()));
                }
                match control.poll() {
                    OpeningPoll::Complete(output) => break context_ready(output, hosts),
                    next => poll = Some(next),
                }
            };
        }
        if matches!(self.phase, Phase::Cuts { .. }) {
            let Phase::Cuts { mut context, mut parts, id: mut part_id, step } =
                std::mem::replace(&mut self.phase, Phase::Taken)
            else {
                return Err(ProgramError::StaleRequest);
            };
            let Cutting::Cut(mut mesh, mut layered) = step else { return Err(ProgramError::StaleRequest) };
            self.phase = loop {
                // Accept the geometry and publish its diagnostics once; a stop
                // keeps only the reached kernel failures, an unwind resumes.
                let restate = self.frame.outer_bounds(&mesh).map(|b| (b, router.recorded_host_bounds(id)));
                let outcome = execute_part(mesh, &context.voids, layered, id, router.tessellation_quality());
                let mut cut = match outcome.accept(router, self.host) {
                    Ok(cut) => cut,
                    Err(error) => break Phase::Complete(Err(error)),
                };
                if let Some((bounds, recorded)) = restate {
                    router.restate_host_bounds(id, recorded, bounds);
                }
                clean_cut(&mut cut, styled);
                keep_cut(&mut parts, part_id, cut);
                match take_part(&mut parts, &mut context) {
                    Some((next_id, next, next_layered)) => (part_id, mesh, layered) = (next_id, next, next_layered),
                    None => break Phase::Complete(Ok(parts_output(parts))),
                }
            };
        }
        match &self.phase {
            Phase::Complete(_) => Ok(()),
            _ => Err(ProgramError::Outstanding),
        }
    }

    pub(super) fn take_result(&mut self) -> Option<Result<ProductOutput>> {
        match std::mem::replace(&mut self.phase, Phase::Taken) {
            Phase::Complete(result) => Some(result),
            other => {
                self.phase = other;
                None
            }
        }
    }
}

/// The host geometry is complete: capture its void context, unless there is
/// no sub-mesh to cut or no opening to cut it by.
fn hosts_complete<'a>(host: &'a DecodedEntity, ids: &'a [u32], hosts: Result<ProductOutput>) -> Phase<'a> {
    match hosts {
        Ok(ProductOutput::Styled(sub_meshes)) if sub_meshes.is_empty() => {
            Phase::Complete(Ok(ProductOutput::Styled(StyledParts::new())))
        }
        Ok(hosts) if ids.is_empty() => Phase::Complete(Ok(hosts)),
        Ok(hosts) => poll_openings(Box::new(OpeningControl::host(host, ids)), hosts),
        Err(error) => Phase::Complete(Err(error)),
    }
}

/// Poll the host-opening control for its next request. A stop reached by
/// any stage ends the control before its next request, and the completed
/// context is checked once more before any part is cut.
fn poll_openings(mut control: Box<OpeningControl<'_>>, hosts: ProductOutput) -> Phase<'_> {
    if let Err(stop) = crate::resource::check_current() {
        return Phase::Complete(Err(stop.into()));
    }
    match control.poll() {
        OpeningPoll::Complete(output) => context_ready(output, hosts),
        poll => Phase::Openings { control, poll: Some(poll), hosts },
    }
}

/// The captured void context is checked once more, then cuts the first host part.
fn context_ready<'a>(output: Result<OpeningOutput>, hosts: ProductOutput) -> Phase<'a> {
    let context = match output.and_then(|output| {
        crate::resource::check_current()?;
        Ok(output)
    }) {
        Ok(OpeningOutput::Context(context)) => context,
        Ok(_) => return Phase::Complete(Err(protocol("host openings output"))),
        Err(error) => return Phase::Complete(Err(error)),
    };
    let (context, parts) = match hosts {
        ProductOutput::Retained(..) => return Phase::Complete(Err(protocol("retained opening requires J2"))),
        ProductOutput::Parts(parts) => (HostCut::for_merged(context, &parts), Parts::Merged { parts, next: 0 }),
        // INHERIT the discriminator rather than assuming rep-item ids: a
        // layered producer must never relabel material ids as items (#3199).
        ProductOutput::Styled(sub_meshes) => (HostCut::for_styled(context, &sub_meshes), Parts::Styled(CutQueue::new(sub_meshes))),
    };
    advance(Box::new(context), parts)
}

/// Clean the slivers the cut can introduce at opening seams.
fn clean_cut(mesh: &mut Mesh, styled: bool) {
    // Same closure-preserving hygiene as the untextured source chokepoints
    // (#7292).
    clean_void_output(mesh);
    // Instancing: a void-cut mesh no longer reproduces its representation's
    // canonical geometry, so it can never be shared. Drop any metadata that
    // rode along from the (pre-cut) mapped item.
    if !styled {
        mesh.instance_meta = None;
    }
}

/// Keep a cleaned part.
fn keep_cut(parts: &mut Parts, id: u32, mesh: Mesh) {
    match parts {
        Parts::Merged { parts, next } => {
            if let Some(slot) = parts.get_mut(*next) {
                *slot = mesh;
            }
            *next += 1;
        }
        Parts::Styled(queue) => queue.keep(id, mesh),
    }
}

/// The next part to cut, its geometry id, and its layer-adjacency proof.
fn take_part(parts: &mut Parts, context: &mut HostCut) -> Option<(u32, Mesh, ProvenAxes)> {
    let (id, mesh) = match parts {
        Parts::Merged { parts, next } => parts.get_mut(*next).map(|part| (0, std::mem::take(part)))?,
        Parts::Styled(queue) => queue.take()?,
    };
    Some((id, mesh, context.pop_layered()))
}

fn parts_output(parts: Parts) -> ProductOutput {
    match parts {
        Parts::Merged { parts, .. } => ProductOutput::Parts(parts),
        Parts::Styled(queue) => ProductOutput::Styled(queue.into_done()),
    }
}

/// Keep a cleaned part, then cut the next one or complete.
fn next_cut<'a>(context: Box<HostCut>, mut parts: Parts, id: u32, mesh: Mesh) -> Phase<'a> {
    keep_cut(&mut parts, id, mesh);
    advance(context, parts)
}

fn advance<'a>(mut context: Box<HostCut>, mut parts: Parts) -> Phase<'a> {
    match take_part(&mut parts, &mut context) {
        Some((id, mesh, layered)) => Phase::Cuts { context, parts, id, step: Cutting::Cut(mesh, layered) },
        None => Phase::Complete(Ok(parts_output(parts))),
    }
}
