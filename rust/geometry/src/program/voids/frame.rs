// SPDX-License-Identifier: MPL-2.0
//! The cut frame of one voided host (`router::transforms::cut_frame`): chosen
//! on the first request, given up when the host's geometry outgrows it, and
//! undone once by placing the finished cut.
use super::{hosts_complete, Phase, VoidControl};
use crate::program::product::{ProductControl, ProductOutput};
use crate::router::processing::SourceHygiene;
use crate::router::voids::small_parts::settle_aside;
use crate::{GeometryRouter, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// The walk of a host that has openings to cut.
pub(super) fn host_walk(host: &DecodedEntity, styled: bool) -> ProductControl<'_> {
    if styled {
        ProductControl::styled(host, false, None, SourceHygiene::VoidHost)
    } else {
        ProductControl::merged(host, SourceHygiene::VoidHost)
    }
}

impl<'a> VoidControl<'a> {
    /// Choose the cut frame: the chain root's when the host's walk is still
    /// ahead and there is something to cut.
    pub(super) fn choose_frame(&mut self, router: &GeometryRouter, decoder: &mut EntityDecoder) {
        let own_frame = matches!(&self.phase, Phase::Host(_, ids) if !ids.is_empty());
        self.frame.choose(self.host, own_frame, router, decoder);
    }

    /// The host walk completed. A host that outgrew its root frame is walked
    /// again in the caller's; otherwise its void context is captured.
    pub(super) fn hosts_walked(&mut self, ids: &'a [u32], hosts: Result<ProductOutput>) -> Phase<'a> {
        let outgrown = match &hosts {
            Ok(ProductOutput::Parts(parts)) => self.frame.outgrown_by(parts.iter()),
            Ok(ProductOutput::Styled(subs)) => self.frame.outgrown_by(subs.parts.iter().map(|part| &part.sub.mesh)),
            _ => false,
        };
        if outgrown {
            return Phase::Host(host_walk(self.host, self.styled), ids);
        }
        hosts_complete(self.host, ids, hosts)
    }

    /// Place a completed cut into the caller's frame, once. The small parts
    /// that rejoined it were rounded again, so their corners settle here.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn place(&mut self, router: &GeometryRouter) {
        let (mut output, rejoined) = match std::mem::replace(&mut self.phase, Phase::Taken) {
            Phase::Placing(output, rejoined) => (output, rejoined),
            Phase::Complete(Ok(output)) => (output, Vec::new()),
            phase => {
                self.phase = phase;
                return;
            }
        };
        if let Some(at) = self.frame.take_placement() {
            match &mut output {
                ProductOutput::Parts(parts) => {
                    for (idx, part) in parts.iter_mut().enumerate() {
                        router.place_root_frame_cut(part, &at);
                        if let Some(from) = rejoined.get(idx).copied().flatten() {
                            settle_aside(part, from);
                        }
                    }
                }
                ProductOutput::Styled(subs) => {
                    for (idx, sub) in subs.subs_mut(0).enumerate() {
                        router.place_root_frame_cut_sub(sub, &at);
                        if let Some(from) = rejoined.get(idx).copied().flatten() {
                            settle_aside(&mut sub.mesh, from);
                        }
                    }
                }
                ProductOutput::Retained(..) => {}
            }
        }
        // Moving this cut onto a copy would round those parts again, unsettled.
        #[cfg(not(target_arch = "wasm32"))]
        if rejoined.iter().any(Option::is_some) {
            router.observe_cut_part(self.host.id, || false);
        }
        self.phase = Phase::Complete(Ok(output));
    }
}
