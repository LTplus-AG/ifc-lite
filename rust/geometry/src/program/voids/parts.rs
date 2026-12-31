// SPDX-License-Identifier: MPL-2.0
//! The host parts one void context cuts in turn. Each part's small pieces no
//! opening reaches wait here, uncut, and rejoin it after its cleanup (#14427).
use crate::program::openings::protocol;
use crate::program::product::ProductOutput;
use crate::router::voids::{small_parts, VoidContext};
use crate::styled_parts::CutQueue;
use crate::{Mesh, Result};

pub(super) struct Parts {
    hosts: Hosts,
    /// What was set aside from the part currently being cut. Boxed so `Parts`,
    /// `Phase`, and `VoidControl` pay one pointer instead of a full `Mesh`.
    current_aside: Option<Box<Mesh>>,
    #[cfg(not(target_arch = "wasm32"))]
    any_rejoined: bool,
}

/// The cut host geometry: merged frame parts are cut in place; voided
/// sub-meshes are collected anew, keeping only non-empty ones.
enum Hosts {
    Merged { parts: Vec<Mesh>, next: usize },
    Styled(CutQueue),
}

impl Parts {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(hosts: ProductOutput) -> Result<Self> {
        let hosts = match hosts {
            ProductOutput::Retained(..) => {
                return Err(protocol("retained opening requires J2"));
            }
            ProductOutput::Parts(parts) => Hosts::Merged { parts, next: 0 },
            // INHERIT the discriminator rather than assuming rep-item ids: a
            // layered producer must never relabel material ids as items (#3199).
            ProductOutput::Styled(sub_meshes) => Hosts::Styled(CutQueue::new(sub_meshes)),
        };
        Ok(Self {
            hosts,
            current_aside: None,
            #[cfg(not(target_arch = "wasm32"))]
            any_rejoined: false,
        })
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn any_rejoined(&self) -> bool {
        self.any_rejoined
    }
}

/// Keep a cleaned part, rejoining any untouched small pieces set aside from it.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn keep_cut(parts: &mut Parts, id: u32, mut mesh: Mesh) {
    if let Some(mut aside) = parts.current_aside.take() {
        if matches!(parts.hosts, Hosts::Merged { .. }) {
            aside.instance_meta = None;
        }
        if mesh.indices.is_empty() {
            mesh = *aside;
        } else {
            mesh.merge(&aside);
        }
    }
    match &mut parts.hosts {
        Hosts::Merged { parts, next } => {
            if let Some(slot) = parts.get_mut(*next) {
                *slot = mesh;
            }
            *next += 1;
        }
        Hosts::Styled(queue) => queue.keep(id, mesh),
    }
}

/// The next part to cut, and its geometry id. A part set aside whole has
/// nothing to cut and is kept as it is.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn take_part(parts: &mut Parts, context: &VoidContext) -> Option<(u32, Mesh)> {
    loop {
        let (id, mut mesh) = match &mut parts.hosts {
            Hosts::Merged { parts, next } => (0, std::mem::take(parts.get_mut(*next)?)),
            Hosts::Styled(queue) => queue.take()?,
        };
        let aside = small_parts::set_aside(&mut mesh, context).map(Box::new);
        if aside.is_some() {
            #[cfg(not(target_arch = "wasm32"))]
            {
                parts.any_rejoined = true;
            }
            if mesh.indices.is_empty() {
                parts.current_aside = aside;
                keep_cut(parts, id, mesh);
                continue;
            }
        }
        parts.current_aside = aside;
        return Some((id, mesh));
    }
}

pub(super) fn parts_output(parts: Parts) -> ProductOutput {
    match parts.hosts {
        Hosts::Merged { parts, .. } => ProductOutput::Parts(parts),
        Hosts::Styled(queue) => ProductOutput::Styled(queue.into_done()),
    }
}
