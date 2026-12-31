// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Necessary exact directed-edge incidence for represented triangle soups.
//! No snapping/edge splits; not a simplicity or non-self-intersection proof.
use rustc_hash::FxHashMap;

/// Exact incidence and volume on the existing kernel grid.
pub(crate) mod kernel_grid;

/// Finite, exact nondegenerate, nonempty triangles with exactly one forward and
/// reverse use of every geometric edge. Numeric signed zero shares one key.
/// Conservatively rejects valid soups with unsplit collinear T-junctions.
pub(crate) fn strict_closed(tris:impl IntoIterator<Item=[[f64;3];3]>)->bool{closed_with_uses(tris,1)}

/// [`strict_closed`], but an edge may also be used twice each way: two parts of
/// one solid that touch along it.
pub(crate) fn closed_touching_edges(tris:impl IntoIterator<Item=[[f64;3];3]>)->bool{closed_with_uses(tris,2)}

/// By geometric edge, its forward and reverse uses.
type EdgeUses=FxHashMap<([u64;3],[u64;3]),(usize,usize)>;

fn closed_with_uses(tris:impl IntoIterator<Item=[[f64;3];3]>,max:usize)->bool{
    let mut edges=EdgeUses::default();
    let mut any=false;
    for tri in tris{
        any=true;
        if !count_edges(&mut edges,&tri,max){return false;}
    }
    any&&edges.values().all(|&(forward,reverse)|forward==reverse)
}

/// Count the edges of `tri`, or `false` where it rules out a closed surface.
/// Not generic, so the engine holds the hash table code once, not per iterator.
#[cfg_attr(target_arch="wasm32",inline(never))]
fn count_edges(edges:&mut EdgeUses,tri:&[[f64;3];3],max:usize)->bool{
    if tri.iter().flatten().any(|x|!x.is_finite())
        || crate::kernel::retriangulate::projection_axis(tri).is_none(){return false;}
    let points=tri.map(|p|p.map(|v|if v==0.0{0}else{v.to_bits()}));
    for i in 0..3{
        let(a,b)=(points[i],points[(i+1)%3]);if a==b{return false;}
        let(key,forward)=if a<b{((a,b),true)}else{((b,a),false)};
        let counts=edges.entry(key).or_default();if forward{counts.0+=1;}else{counts.1+=1;}
        if counts.0>max||counts.1>max{return false;}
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
