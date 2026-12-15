// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Point location by bounded walks and deterministic scan fallback.

use super::{orient, Cdt, NONE, P2};

impl Cdt {
    /// Locate an alive triangle whose closed region contains `p` (ascending-index scan).
    fn locate(&self, p: P2) -> Option<usize> {
        self.locate_with_progress(p, &mut || Ok(())).ok().flatten()
    }

    pub(super) fn locate_with_progress(
        &self,
        p: P2,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<usize>, crate::terrain_cdt::TerrainCdtError> {
        let mut on_edge = None;
        for ti in 0..self.tris.len() {
            progress()?;
            if !self.tris[ti].alive {
                continue;
            }
            let v = self.tris[ti].v;
            let o0 = orient(self.points[v[0]], self.points[v[1]], p);
            let o1 = orient(self.points[v[1]], self.points[v[2]], p);
            let o2 = orient(self.points[v[2]], self.points[v[0]], p);
            if o0 >= 0 && o1 >= 0 && o2 >= 0 {
                if o0 > 0 && o1 > 0 && o2 > 0 {
                    return Ok(Some(ti));
                }
                on_edge.get_or_insert(ti);
            }
        }
        Ok(on_edge)
    }

    /// Deterministic straight-line walk from alive triangle `start`, falling back to `locate`.
    pub(super) fn locate_from(&self, start: usize, p: P2) -> Option<usize> {
        if !self.tris.get(start).is_some_and(|t| t.alive) {
            return self.locate(p);
        }
        let mut cur = start;
        let cap = self.tris.len() * 2 + 16;
        for _ in 0..cap {
            let v = self.tris[cur].v;
            let mut moved = false;
            for e in 0..3 {
                let a = self.points[v[e]];
                let b = self.points[v[(e + 1) % 3]];
                if orient(a, b, p) < 0 {
                    let nb = self.tris[cur].n[e];
                    if nb == NONE || !self.tris[nb].alive {
                        return self.locate(p);
                    }
                    cur = nb;
                    moved = true;
                    break;
                }
            }
            if !moved {
                return Some(cur);
            }
        }
        self.locate(p)
    }

    /// Strict-containment walk-locate (returns `None` on boundary/miss so callers
    /// fall back to canonical lowest-index `locate`).
    pub(super) fn walk_strict_with_progress(
        &self,
        start: usize,
        p: P2,
        progress: &mut dyn FnMut() -> Result<(), crate::terrain_cdt::TerrainCdtError>,
    ) -> Result<Option<usize>, crate::terrain_cdt::TerrainCdtError> {
        if !self.tris.get(start).is_some_and(|t| t.alive) {
            return Ok(None);
        }
        let mut cur = start;
        let cap = self.tris.len().min(4096) + 16;
        for _ in 0..cap {
            progress()?;
            let v = self.tris[cur].v;
            let o0 = orient(self.points[v[0]], self.points[v[1]], p);
            let o1 = orient(self.points[v[1]], self.points[v[2]], p);
            let o2 = orient(self.points[v[2]], self.points[v[0]], p);
            if o0 > 0 && o1 > 0 && o2 > 0 {
                return Ok(Some(cur));
            }
            let e = if o0 < 0 {
                0
            } else if o1 < 0 {
                1
            } else if o2 < 0 {
                2
            } else {
                return Ok(None);
            };
            let nb = self.tris[cur].n[e];
            if nb == NONE || !self.tris[nb].alive {
                return Ok(None);
            }
            cur = nb;
        }
        Ok(None)
    }
}
