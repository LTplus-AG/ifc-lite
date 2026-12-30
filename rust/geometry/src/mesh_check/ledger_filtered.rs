// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Filtered edge-ledger walks restricted to edges between a caller-chosen
//! vertex subset (#15108).

use super::{
    bits, bits_zero_folded, grid_div, grid_mul, position, Degenerate, EdgeLedger, Key3, VertexKey,
};
use rustc_hash::FxHashMap;

#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn vertex_key(positions: &[f32], key: VertexKey, i: u32) -> Key3 {
    match key {
        VertexKey::Bits => bits(position(positions, i)),
        VertexKey::BitsZeroFolded => bits_zero_folded(position(positions, i)),
        VertexKey::GridDiv(q) => grid_div(position(positions, i), q),
        VertexKey::GridMul(k) => grid_mul(position(positions, i), k),
        VertexKey::Index => [i64::from(i), 0, 0],
    }
}

impl EdgeLedger {
    /// [`build_raw`](Self::build_raw) restricted to edges whose endpoints both satisfy `include`.
    pub fn build_raw_filtered(
        positions: &[f32],
        indices: &[u32],
        key: VertexKey,
        degenerate: Degenerate,
        include: impl Fn(u32) -> bool,
    ) -> Self {
        let mut ledger = Self { uses: FxHashMap::default(), rejected: false };
        ledger.refill_filtered(positions, indices, key, degenerate, include);
        ledger
    }

    /// Clear this ledger and walk `indices`, keeping edges whose endpoints both
    /// satisfy `include`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn refill_filtered(
        &mut self,
        positions: &[f32],
        indices: &[u32],
        key: VertexKey,
        degenerate: Degenerate,
        include: impl Fn(u32) -> bool,
    ) {
        self.uses.clear();
        self.rejected = false;
        if degenerate == Degenerate::SkipEdge {
            for &[i0, i1, i2] in indices.as_chunks::<3>().0 {
                let (in0, in1) = (include(i0), include(i1));
                if !in0 && !in1 {
                    continue;
                }
                let in2 = include(i2);
                if in0 && in1 && in2 {
                    let (ka, kb, kc) = (
                        vertex_key(positions, key, i0),
                        vertex_key(positions, key, i1),
                        vertex_key(positions, key, i2),
                    );
                    if ka != kb {
                        self.record_edge(ka, kb);
                    }
                    if kb != kc {
                        self.record_edge(kb, kc);
                    }
                    if kc != ka {
                        self.record_edge(kc, ka);
                    }
                } else if in2 {
                    let (u, v) = if in1 { (i1, i2) } else { (i2, i0) };
                    let (ku, kv) = (vertex_key(positions, key, u), vertex_key(positions, key, v));
                    if ku != kv {
                        self.record_edge(ku, kv);
                    }
                } else if in0 && in1 {
                    let (ku, kv) = (vertex_key(positions, key, i0), vertex_key(positions, key, i1));
                    if ku != kv {
                        self.record_edge(ku, kv);
                    }
                }
            }
            return;
        }
        for &[i0, i1, i2] in indices.as_chunks::<3>().0 {
            let (in0, in1, in2) = (include(i0), include(i1), include(i2));
            if degenerate == Degenerate::SkipTriangle
                && ((!in0 && (!in1 || !in2)) || (!in1 && !in2))
            {
                continue;
            }
            let (ka, kb, kc) = (
                vertex_key(positions, key, i0),
                vertex_key(positions, key, i1),
                vertex_key(positions, key, i2),
            );
            if ka == kb || kb == kc || kc == ka {
                if degenerate == Degenerate::Reject {
                    self.rejected = true;
                    break;
                }
                continue;
            }
            if in0 && in1 {
                self.record_edge(ka, kb);
            }
            if in1 && in2 {
                self.record_edge(kb, kc);
            }
            if in2 && in0 {
                self.record_edge(kc, ka);
            }
        }
    }
}
