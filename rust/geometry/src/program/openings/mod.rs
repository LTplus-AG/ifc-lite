// SPDX-License-Identifier: MPL-2.0
//! Owned opening source capture and numerical execution. A host's void
//! context is captured by polled controls whose source admissions, numerical
//! packets and canonical item children are separate requests; each host part
//! is then cut by an owned [`execute::Execution`] whose diagnostics publish
//! once. The synchronous drain below is the only source executor today.
mod classify;
mod decision;
mod effects;
pub(crate) mod execute;
mod host;
mod planar;
pub(crate) mod ready;
mod rectangular;
pub(crate) mod requests;

use crate::program::opening::{OpeningBounds, OpeningChild, OpeningProgram};
use crate::program::product::ProductOutput;
use crate::router::voids::bool2d_path::Bool2dCut;
use crate::router::voids::{CutterKind, ParamRectCut, VoidContext};
use crate::{Error, GeometryRouter, Mesh, Result};
#[cfg(test)]
use classify::Classifier;
use host::HostOpenings;
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use requests::{OpeningReady, OpeningReply, OpeningSource};

pub(crate) enum OpeningOutput {
    Context(VoidContext),
    Classified(Vec<CutterKind>),
    Meshes(Vec<Mesh>),
    Bounds(OpeningBounds),
    Rectangle(Option<ParamRectCut>),
    Planar(Option<Bool2dCut>),
}

pub(crate) enum OpeningPoll {
    Source(OpeningSource),
    Ready(OpeningReady),
    /// The reached item's canonical child program.
    Geometry,
    Complete(Result<OpeningOutput>),
}

/// World-space bounds (`origin` folded in) of a host or an opening body.
type HostBounds = (crate::Point3<f64>, crate::Point3<f64>);

/// World bounds of every triangle-bearing mesh, or `None` when there is none.
fn world_bounds<'m>(meshes: impl IntoIterator<Item = &'m Mesh>) -> Option<HostBounds> {
    meshes
        .into_iter()
        .filter(|mesh| mesh.triangle_count() > 0)
        .map(|mesh| {
            let (min, max) = mesh.bounds();
            let origin = crate::Vector3::from(mesh.origin);
            (min.cast::<f64>() + origin, max.cast::<f64>() + origin)
        })
        .reduce(|(a_min, a_max), (b_min, b_max)| (a_min.inf(&b_min), a_max.sup(&b_max)))
}

/// How far an opening body may lie from the host's bounds and still be
/// classified, in metres: an opening flush with a host face is still cut.
const HOST_BOUNDS_MARGIN: f64 = 1.0e-3;

/// A slab split into parts gives every part all of the slab's openings, most
/// of them far from the part (#14136). An opening body that lies wholly
/// outside the host's world bounds cannot cut it. Returns `false` when either
/// side is unknown.
fn lies_outside<'m>(host: Option<HostBounds>, body: impl IntoIterator<Item = &'m Mesh>) -> bool {
    let (Some((host_min, host_max)), Some((min, max))) = (host, world_bounds(body)) else {
        return false;
    };
    (0..3).any(|axis| {
        // Never tighter than f32 storage resolves at the host's coordinates.
        let margin = HOST_BOUNDS_MARGIN.max(1.0e-6 * host_min[axis].abs().max(host_max[axis].abs()));
        min[axis] > host_max[axis] + margin || max[axis] < host_min[axis] - margin
    })
}

/// Which opening bodies one classification pass drops unclassified.
#[derive(Default)]
struct HostReach {
    bounds: Option<HostBounds>,
    missed: bool,
}

impl HostReach {
    /// Whether to drop this body. The first one outside is classified all the
    /// same: it cuts nothing, but the host is then still reported and cut as
    /// one with an opening that misses it (#10510, #845).
    fn drops<'m>(&mut self, body: impl IntoIterator<Item = &'m Mesh>) -> bool {
        lies_outside(self.bounds, body) && std::mem::replace(&mut self.missed, true)
    }
}

/// The root of one opening control. It borrows its caller's host or element
/// and opening ids; only decoded occurrences and probe state are owned.
pub(crate) struct OpeningControl<'a>(Root<'a>);
enum Root<'a> {
    Host(HostOpenings<'a>),
    #[cfg(test)]
    Classifier(Classifier<'a>),
    Probe(&'a DecodedEntity, OpeningProgram),
}

impl<'a> OpeningControl<'a> {
    /// Capture `host`'s void context for the requested `ids`.
    pub(crate) fn host(host: &'a DecodedEntity, ids: &'a [u32]) -> Self {
        Self(Root::Host(HostOpenings::new(host, ids)))
    }

    /// Capture openings for a walked host. Far openings can affect their
    /// neighbours when cutters merge, so keep the full set on ordinary hosts.
    pub(super) fn for_walked_host(
        host: &'a DecodedEntity,
        ids: &'a [u32],
        hosts: &ProductOutput,
    ) -> Self {
        const MIN_OPENINGS_FOR_HOST_BOUNDS: usize = 33;
        if ids.len() < MIN_OPENINGS_FOR_HOST_BOUNDS {
            return Self::host(host, ids);
        }
        let bounds = match hosts {
            ProductOutput::Parts(parts) => world_bounds(parts),
            ProductOutput::Styled(styled) => {
                // Empty meshes can stand in for instances placed elsewhere.
                let meshes = || styled.parts.iter().map(|part| &part.sub.mesh);
                meshes().all(|mesh| mesh.triangle_count() > 0).then(|| world_bounds(meshes())).flatten()
            }
            ProductOutput::Retained(..) => None,
        };
        let mut control = HostOpenings::new(host, ids);
        control.within(bounds);
        Self(Root::Host(control))
    }

    /// Classify `ids` for `host`; `recording` publishes statistics and the
    /// host diagnostic, quiet mode publishes nothing.
    #[cfg(test)]
    pub(crate) fn classifier(host: &'a DecodedEntity, ids: &'a [u32], recording: bool) -> Self {
        Self(Root::Classifier(Classifier::new(host, ids, recording)))
    }

    pub(crate) fn probe(element: &'a DecodedEntity, meshes: bool) -> Self {
        Self(Root::Probe(element, OpeningProgram::new(meshes)))
    }

    pub(crate) fn poll(&mut self) -> OpeningPoll {
        match &mut self.0 {
            Root::Host(control) => control.poll(),
            #[cfg(test)]
            Root::Classifier(control) => control.poll(),
            Root::Probe(_, control) => control.poll(),
        }
    }

    pub(crate) fn source(
        &self,
        source: OpeningSource,
        router: &GeometryRouter,
        decoder: &mut EntityDecoder,
    ) -> OpeningReply {
        match &self.0 {
            Root::Host(control) => control.source(source, router, decoder),
            #[cfg(test)]
            Root::Classifier(control) => control.source(source, router, decoder),
            Root::Probe(element, control) => control.source(element, source, router, decoder),
        }
    }

    pub(crate) fn child(&self, router: &GeometryRouter) -> Result<OpeningChild<'_>> {
        match &self.0 {
            Root::Host(control) => control.child(router),
            #[cfg(test)]
            Root::Classifier(control) => control.child(router),
            Root::Probe(_, control) => control.child(router),
        }
    }

    pub(crate) fn resume(&mut self, reply: OpeningReply, router: &GeometryRouter) {
        match &mut self.0 {
            Root::Host(control) => control.resume(reply, router),
            #[cfg(test)]
            Root::Classifier(control) => control.resume(reply, router),
            Root::Probe(_, control) => control.resume(reply),
        }
    }

    /// Run every request synchronously against one router and decoder. A
    /// reached stop ends the control before its next request.
    pub(crate) fn drain(mut self, router: &GeometryRouter, decoder: &mut EntityDecoder) -> Result<OpeningOutput> {
        loop {
            crate::resource::check_current()?;
            let reply = match self.poll() {
                OpeningPoll::Source(source) => self.source(source, router, decoder),
                OpeningPoll::Ready(ready) => ready.execute(),
                OpeningPoll::Geometry => {
                    OpeningReply::Parts(self.child(router).and_then(|child| child.run(router, decoder)))
                }
                OpeningPoll::Complete(output) => return output,
            };
            self.resume(reply, router);
        }
    }
}

/// Capture a host's void context, as the void program does. A stop reached by
/// any stage, including an Option-returning fast-path probe, is returned.
#[cfg(test)]
pub(crate) fn context(
    host: &DecodedEntity,
    ids: &[u32],
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Result<VoidContext> {
    let output = OpeningControl::host(host, ids).drain(router, decoder)?;
    crate::resource::check_current()?;
    match output {
        OpeningOutput::Context(context) => Ok(context),
        _ => Err(protocol("host openings output")),
    }
}

/// Classify a host's requested openings.
#[cfg(test)]
pub(crate) fn classify(
    host: &DecodedEntity,
    ids: &[u32],
    recording: bool,
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Result<Vec<CutterKind>> {
    match OpeningControl::classifier(host, ids, recording).drain(router, decoder)? {
        OpeningOutput::Classified(openings) => Ok(openings),
        _ => Err(protocol("classifier output")),
    }
}

pub(crate) fn item_meshes(
    element: &DecodedEntity,
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Result<Vec<Mesh>> {
    match OpeningControl::probe(element, true).drain(router, decoder)? {
        OpeningOutput::Meshes(meshes) => Ok(meshes),
        _ => Err(protocol("opening meshes output")),
    }
}

pub(crate) fn item_bounds(
    element: &DecodedEntity,
    router: &GeometryRouter,
    decoder: &mut EntityDecoder,
) -> Result<OpeningBounds> {
    match OpeningControl::probe(element, false).drain(router, decoder)? {
        OpeningOutput::Bounds(bounds) => Ok(bounds),
        _ => Err(protocol("opening bounds output")),
    }
}

pub(crate) fn protocol(what: &str) -> Error {
    Error::geometry(format!("opening program protocol: {what}"))
}

/// An ordinary source fault is a miss; a typed stop is never one.
fn source_option<T>(result: Result<T>) -> Result<Option<T>> {
    match crate::resource::observe(result) {
        Ok(value) => Ok(Some(value)),
        Err(error @ Error::ProgramStopped(_)) => Err(error),
        Err(_) => Ok(None),
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod host_tests;
#[cfg(test)]
mod unmeshable_tests;
