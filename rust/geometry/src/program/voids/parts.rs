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
    /// What was set aside from each part not kept yet, in part order.
    aside: std::vec::IntoIter<Option<Mesh>>,
    rejoined: Rejoined,
}

/// Per mesh of the output, the index its rejoined small parts start at.
pub(super) type Rejoined = Vec<Option<usize>>;

/// The cut host geometry: merged frame parts are cut in place; voided
/// sub-meshes are collected anew, keeping only non-empty ones.
enum Hosts {
    Merged { parts: Vec<Mesh>, next: usize },
    Styled(CutQueue),
}

impl Parts {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(mut hosts: ProductOutput, context: &VoidContext) -> Result<Self> {
        let aside: Vec<_> = match &mut hosts {
            ProductOutput::Retained(..) => return Err(protocol("retained opening requires J2")),
            ProductOutput::Parts(parts) => parts
                .iter_mut()
                .map(|part| small_parts::set_aside(part, context))
                .collect(),
            ProductOutput::Styled(subs) => subs
                .subs_mut(0)
                .map(|sub| small_parts::set_aside(&mut sub.mesh, context))
                .collect(),
        };
        let hosts = match hosts {
            ProductOutput::Retained(..) => return Err(protocol("retained opening requires J2")),
            ProductOutput::Parts(parts) => Hosts::Merged { parts, next: 0 },
            // INHERIT the discriminator rather than assuming rep-item ids: a
            // layered producer must never relabel material ids as items (#3199).
            ProductOutput::Styled(sub_meshes) => Hosts::Styled(CutQueue::new(sub_meshes)),
        };
        Ok(Self {
            hosts,
            aside: aside.into_iter(),
            rejoined: Vec::new(),
        })
    }
}

/// Keep a cleaned part, with what was set aside from it behind it.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn keep_cut(parts: &mut Parts, id: u32, mut mesh: Mesh) {
    let aside = parts.aside.next().flatten();
    let from = aside.as_ref().map(|_| mesh.indices.len());
    if let Some(aside) = aside {
        if mesh.indices.is_empty() {
            mesh = aside;
        } else {
            mesh.merge(&aside);
        }
    }
    if matches!(parts.hosts, Hosts::Merged { .. }) || !mesh.is_empty() {
        parts.rejoined.push(from);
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
pub(super) fn take_part(parts: &mut Parts) -> Option<(u32, Mesh)> {
    loop {
        let (id, mesh) = match &mut parts.hosts {
            Hosts::Merged { parts, next } => (0, std::mem::take(parts.get_mut(*next)?)),
            Hosts::Styled(queue) => queue.take()?,
        };
        if !mesh.indices.is_empty() || !matches!(parts.aside.as_slice().first(), Some(Some(_))) {
            return Some((id, mesh));
        }
        keep_cut(parts, id, mesh);
    }
}

pub(super) fn parts_output(parts: Parts) -> (ProductOutput, Rejoined) {
    let output = match parts.hosts {
        Hosts::Merged { parts, .. } => ProductOutput::Parts(parts),
        Hosts::Styled(queue) => ProductOutput::Styled(queue.into_done()),
    };
    (output, parts.rejoined)
}
