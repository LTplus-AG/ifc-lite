// SPDX-License-Identifier: MPL-2.0
//! The cut frame of one voided host (`router::transforms::cut_frame`): chosen
//! on the first request, given up when the host's geometry outgrows it, and
//! undone once by placing the finished cut.
use super::{Phase, VoidControl};
use crate::program::product::{ProductControl, ProductOutput};
use crate::router::processing::SourceHygiene;
use crate::rect_fast::own_planes::{self, Left, OnGrid, Own};
use crate::router::transforms::cut_frame::RootPlacement;
use crate::router::voids::VoidContext;
use crate::{GeometryRouter, Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// The walk of a host that has openings to cut.
pub(super) fn host_walk<'a>(host: &'a DecodedEntity, styled: bool, ids: &[u32]) -> ProductControl<'a> {
    let hygiene = if ids.is_empty() { SourceHygiene::Watertight } else { SourceHygiene::VoidHost };
    if styled {
        ProductControl::styled(host, false, None, hygiene)
    } else {
        ProductControl::merged(host, hygiene)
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
            return Phase::Host(host_walk(self.host, self.styled, ids), ids);
        }
        self.hosts_complete(ids, hosts)
    }

    /// Why no cut of this host may leave the grid, asked before its walk.
    pub(super) fn stays_on_grid(&self, router: &GeometryRouter) -> Option<OnGrid> {
        if !matches!(self.phase, Phase::Host(..)) {
            return Some("its layers are cut one by one");
        }
        if crate::resource::is_active() {
            return Some("the work is charged to an account");
        }
        // With an offset `processing` may turn the finished wall into the frame of a site, and store
        // it again. Which site that is can't be seen here.
        let offset = router.config().rtc_offset != (0.0, 0.0, 0.0);
        (cfg!(not(target_arch = "wasm32")) && offset).then_some("the wall may be turned later")
    }

    /// Place a completed cut into the caller's frame, once. Its twin `own` on the planes of the
    /// file goes the same way, and replaces it if it is better as stored.
    pub(super) fn place(&mut self, own: Option<Box<Own>>, router: &GeometryRouter) {
        router.left_grid.take();
        let Phase::Complete(Ok(output)) = &mut self.phase else {
            return;
        };
        // Moving a cut that rejoined small parts onto a copy would re-round them.
        #[cfg(not(target_arch = "wasm32"))]
        if std::mem::take(&mut self.any_rejoined) {
            router.observe_cut_part(self.host.id, || false);
        }
        let at = self.frame.take_placement();
        let own = own.and_then(|own| {
            let Own { mut mesh, volume, gap } = *own;
            super::clean_cut(&mut mesh, self.styled);
            Some((with_mesh(output, mesh)?, volume, gap))
        });
        if let Some(at) = &at {
            place_output(output, at, router);
        }
        let Some((mut twin, volume, gap)) = own else { return };
        if let Some(at) = &at {
            place_output(&mut twin, at, router);
        }
        let (Some(now), Some(on_grid)) = (single(&twin), single(output)) else { return };
        let left = Left { on_grid: on_grid.clone(), volume, gap };
        match left.compare(now, on_grid) {
            Ok(()) => {
                *output = twin;
                router.left_grid.replace(Some(left));
            }
            Err(reason) => own_planes::report(self.host.id, reason),
        }
    }
}

/// Both the cut and its twin go through here, by one copy of it in the engine.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn place_output(output: &mut ProductOutput, at: &RootPlacement, router: &GeometryRouter) {
    match output {
        ProductOutput::Parts(parts) => {
            for part in parts {
                router.place_root_frame_cut(part, at);
                // Baking the site can round distinct skin edges into the
                // same grid cell after the cut-frame check (#14671).
                crate::csg::ClippingProcessor::separate_skin_edges(part);
            }
        }
        ProductOutput::Styled(subs) => {
            subs.subs_mut(0).for_each(|sub| router.place_root_frame_cut_sub(sub, at))
        }
        ProductOutput::Retained(..) => {}
    }
}

/// The mesh of an output that has only one.
fn single(output: &ProductOutput) -> Option<&Mesh> {
    match output {
        ProductOutput::Parts(parts) if parts.len() == 1 => parts.first(),
        ProductOutput::Styled(subs) if subs.parts.len() == 1 => subs.parts.first().map(|part| &part.sub.mesh),
        _ => None,
    }
}

/// `output` with `mesh` for its only one.
fn with_mesh(output: &ProductOutput, mesh: Mesh) -> Option<ProductOutput> {
    single(output)?;
    Some(match output {
        ProductOutput::Styled(subs) => {
            let mut subs = subs.clone();
            subs.subs_mut(0).next()?.mesh = mesh;
            ProductOutput::Styled(subs)
        }
        _ => ProductOutput::Parts(vec![mesh]),
    })
}

/// Keep what is cut by `context` on the grid, if there is a reason.
pub(super) fn keep_on_grid(context: &VoidContext, stays: Option<OnGrid>) {
    if let (Some(param), Some(reason)) = (&context.param, stays) {
        param.own.replace(Some(Err(reason)));
    }
}

/// `cut`, which was just made by `context`, with its corners on the planes of the file.
pub(super) fn twin(context: &VoidContext, cut: &Mesh, id: u32) -> Option<Box<Own>> {
    let own = context.param.as_ref()?.own.take()?.and_then(|mut own| {
        // Another way of cutting can have had the last word.
        if own.mesh.indices != cut.indices {
            return Err("the wall was cut in another way");
        }
        own.mesh = Mesh { positions: std::mem::take(&mut own.mesh.positions), ..cut.clone() };
        Ok(own)
    });
    own.map_err(|reason| own_planes::report(id, reason)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
    use crate::router::RouterConfig;
    use crate::styled_parts::StyledParts;
    use crate::world_frame_fixture::{placed_box_mesh, WorldFrameCase};

    #[test]
    fn translated_site_rechecks_only_unstyled_cut_skins_14671() {
        let mut decoder = EntityDecoder::new(
            "
#1=IFCCARTESIANPOINT((0.,0.,-0.0004730224609375));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCSITE('0000000000000000000004',$,'Site',$,$,#3,$,$,.ELEMENT.,$,$,$,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCLOCALPLACEMENT(#3,#6);
#8=IFCWALL('0000000000000000000008',$,'Wall',$,$,#7,$,$,$);
",
        );
        let host = decoder.decode_by_id(8).unwrap();
        let router = GeometryRouter::from_config(RouterConfig {
            local_frame: Some(false),
            ..RouterConfig::default()
        });

        // Isolate the last placement using a finished cut. The skins straddle
        // 0.5 mm in site space. Translating by -31/65536 m puts both within
        // 0.05 mm of zero, so their diagonals now coincide on both grids.
        let cut = placed_box_mesh(
            WorldFrameCase::AtOrigin,
            [0., 0., 14. / 32768.],
            [0.125, 0.125, 17. / 32768.],
        );
        let volume = signed_volume(&cut);
        let grids = [VertexKey::GridMul(1e4), VertexKey::GridMul(1e3)];
        for key in grids {
            assert!(EdgeLedger::build(&cut, key, Degenerate::SkipTriangle).strictly_paired());
        }
        for styled in [true, false] {
            let mut control = if styled {
                VoidControl::styled(&host, &[9], None)
            } else {
                VoidControl::merged(&host, &[9])
            };
            control.choose_frame(&router, &mut decoder);
            let mut mesh = cut.clone();
            super::super::clean_cut(&mut mesh, styled);
            let output = if styled {
                let mut subs = StyledParts::new();
                subs.add(10, mesh);
                ProductOutput::Styled(subs)
            } else {
                ProductOutput::Parts(vec![mesh])
            };
            control.phase = Phase::Complete(Ok(output));
            control.place(None, &router);
            let output = control.take_result().unwrap().unwrap();
            let placed = match &output {
                ProductOutput::Parts(parts) => &parts[0],
                ProductOutput::Styled(subs) => &subs.parts[0].sub.mesh,
                ProductOutput::Retained(..) => unreachable!(),
            };
            assert_eq!(placed.origin, [0.; 3]);
            assert_eq!(placed.bounds().0.z, -3. / 65536.);
            assert!((signed_volume(placed) - volume).abs() <= volume * f64::from(f32::EPSILON));
            assert!(EdgeLedger::build(placed, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired());
            for key in grids {
                let ledger = EdgeLedger::build(placed, key, Degenerate::SkipTriangle);
                assert!(!ledger.is_empty());
                if styled {
                    assert_eq!(placed.triangle_count(), cut.triangle_count());
                    assert!(ledger.multiplicity_defects().over_used > 0);
                } else {
                    assert!(ledger.strictly_paired(), "{key:?}");
                }
            }
        }
    }
}
