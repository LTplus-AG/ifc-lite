// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Necessary exact directed-edge incidence for represented triangle soups.
//! No snapping/edge splits; not a simplicity or non-self-intersection proof.
use crate::mesh_check::{Degenerate,EdgeLedger,VertexKey};

/// Exact incidence and volume on the existing kernel grid.
pub(crate) mod kernel_grid;

/// Finite, exact nondegenerate, nonempty triangles with exactly one forward and
/// reverse use of every geometric edge. Numeric signed zero shares one key.
/// Conservatively rejects valid soups with unsplit collinear T-junctions.
pub(crate) fn strict_closed(tris:impl IntoIterator<Item=[[f64;3];3]>)->bool{closed_with_uses(tris,1)}

/// [`strict_closed`], but an edge may also be used twice each way: two parts of
/// one solid that touch along it.
pub(crate) fn closed_touching_edges(tris:impl IntoIterator<Item=[[f64;3];3]>)->bool{closed_with_uses(tris,2)}

fn closed_with_uses(tris:impl IntoIterator<Item=[[f64;3];3]>,max:u32)->bool{
    let mut edges=EdgeLedger::build_raw(&[],&[],VertexKey::Index,Degenerate::Reject);
    for tri in tris{if !record_triangle(&mut edges,&tri,max){return false;}}
    !edges.is_empty()&&edges.directed_closed()
}

/// The whole test of one triangle, shared by every caller's iterator and kept
/// on the ledger's table, so WASM holds one copy of each (#14671).
#[cfg_attr(not(target_arch="wasm32"),inline)]
#[cfg_attr(target_arch="wasm32",inline(never))]
fn record_triangle(edges:&mut EdgeLedger,tri:&[[f64;3];3],max:u32)->bool{
    if tri.iter().flatten().any(|x|!x.is_finite())
        || crate::kernel::retriangulate::projection_axis(tri).is_none(){return false;}
    let points=tri.map(|p|p.map(|v|if v==0.0{0}else{v.to_bits() as i64}));
    for i in 0..3{
        let(a,b)=(points[i],points[(i+1)%3]);if a==b{return false;}
        let &(forward,reverse)=edges.record_edge(a,b);
        if forward>max||reverse>max{return false;}
    }
    true
}

/// Actual indexed local f32 positions; placement/origin never enter the keys.
/// Known false negative: a closed solid whose neighbours meet at an unsplit
/// collinear T-junction (e.g. after `clean_degenerate`) reads as open.
pub(crate) fn strict_closed_mesh(mesh:&crate::mesh::Mesh)->bool{
    if !mesh.positions.len().is_multiple_of(3) || !mesh.indices.len().is_multiple_of(3) { return false; }
    let count=mesh.positions.len()/3;
    if mesh.indices.iter().any(|&i|i as usize>=count){return false;}
    strict_closed(mesh.indices.chunks_exact(3).map(|t|std::array::from_fn(|k|{
        let i=t[k]as usize*3;
        [f64::from(mesh.positions[i]),f64::from(mesh.positions[i+1]),f64::from(mesh.positions[i+2])]
    })))
}

#[cfg(test)]
#[path="exact_topology_tests.rs"]
mod tests;
