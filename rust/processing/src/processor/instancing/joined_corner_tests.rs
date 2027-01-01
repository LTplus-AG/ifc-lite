// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: closing the gaps of a mesh may change it by less than 1 cm3 and move no corner
//! by more than 0.1 mm. That holds for every copy as it ships, however it is made.

use super::*;
use ifc_lite_geometry::{InstanceMeta, Mesh};
use std::sync::Mutex;

const REP: u128 = 7;

/// The corners and triangles of a box on z = 0 whose floor lies `low` metres below its walls.
fn on_low_floor([x0, size, height]: [f32; 3], low: f32, mesh: &mut Mesh) {
    for side in [[0, 2, 3, 0, 3, 1], [4, 5, 7, 4, 7, 6], [0, 1, 5, 0, 5, 4], [2, 6, 7, 2, 7, 3], [0, 4, 6, 0, 6, 2], [1, 3, 7, 1, 7, 5]] {
        for corner in side {
            let drop = if side == [0, 2, 3, 0, 3, 1] { low } else { 0.0 };
            let at = [x0 + size * (corner & 1) as f32, size * (corner >> 1 & 1) as f32, height * (corner >> 2) as f32 - drop];
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend(at);
            mesh.normals.extend([0.0, 0.0, 1.0]);
        }
    }
}

fn cut_shape_of(boxes: &[([f32; 3], f32)]) -> Mesh {
    let mut mesh = Mesh::new();
    boxes.iter().for_each(|(size, low)| on_low_floor(*size, *low, &mut mesh));
    mesh
}

fn scaled(x: f64, y: f64, z: f64) -> [f64; 16] {
    [x, 0.0, 0.0, 0.0, 0.0, y, 0.0, 0.0, 0.0, 0.0, z, 0.0, 0.0, 0.0, 0.0, 1.0]
}

/// What ships of the copies #2, #3, ... of `source` at `worlds`: the template #1, which is
/// closed where it is published, the records and the meshes made for copies. `kept`: the
/// cache has the shape as it was cut, which it has not where cutting took too long.
fn shipped(source: &Mesh, worlds: &[[f64; 16]], kept: bool) -> (MeshData, Vec<InstanceRecord>, Vec<MeshData>) {
    let cut = MeshData::new(1, "IfcBeam".into(), source.positions.clone(), source.normals.clone(), source.indices.clone(), [1.0; 4]);
    let (template, unjoined) = crate::element::close_template(cut.with_instance(Some(InstanceMeta {
        transform: scaled(1.0, 1.0, 1.0),
        local_transform: None,
        canonical_transform: None,
        rep_identity: REP,
        instanceable: true,
    })));
    let copies = (2..).zip(worlds).map(|(express_id, &world_transform)| {
        let occurrence = RawInstanceOccurrence {
            express_id,
            ifc_type: "IfcBeam".into(),
            global_id: None,
            name: None,
            presentation_layer: None,
            color: [1.0; 4],
            rep_identity: REP,
            world_transform,
            geometry_item_id: None,
        };
        (occurrence, StyleSource::Unstyled)
    });
    let cache = Arc::new(Mutex::new(kept.then(|| (REP as u32, Arc::new(source.clone()))).into_iter().collect()));
    let mut meshes = vec![template];
    let (records, _, _) = finalize_joined_instances(copies.collect(), &mut meshes, &unjoined, &cache, [0.0; 3]);
    let made = meshes.split_off(1);
    (meshes.remove(0), records, made)
}

/// How far joining moved a corner of the copy at `world`, in metres, and the most it can
/// have changed its volume, in m3. All sizes here are exact in `f32`, so nothing else counts.
fn change(source: &Mesh, world: &[f64; 16], ships: &[[f64; 3]]) -> (f64, f64) {
    let cut: Vec<_> = source.positions.chunks_exact(3).map(|p| [0, 1, 2].map(|k| f64::from(p[k]) * world[5 * k])).collect();
    let gone: Vec<_> = cut.iter().zip(ships).map(|(a, b)| [0, 1, 2].map(|k| b[k] - a[k])).collect();
    let moved = gone.iter().flatten().fold(0.0, |m: f64, d| m.max(d.abs()));
    let swept = source.indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| cut[i as usize]);
        let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
        let area = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        t.iter().map(|&i| (0..3).map(|k| gone[i as usize][k] * area[k]).sum::<f64>().abs() / 2.0).fold(0.0, f64::max)
    });
    (moved, swept.sum())
}

fn corners(mesh: &MeshData) -> Vec<[f64; 3]> {
    mesh.positions.chunks_exact(3).map(|p| [0, 1, 2].map(|k| mesh.origin[k] + f64::from(p[k]))).collect()
}

fn placed(template: &MeshData, transform: &[f32; 16]) -> Vec<[f64; 3]> {
    corners(template).iter().map(|p| [0, 1, 2].map(|k| p[k] * f64::from(transform[5 * k]) + f64::from(transform[4 * k + 3]))).collect()
}

/// Joining changed the template by 0.96 cm3. Twice as large, a copy of it would change by
/// 7.7 cm3, and 16 times as large its corners would move by 0.16 mm.
#[test]
fn no_larger_copy_changes_by_more_than_a_mesh_may_14824() {
    let source = cut_shape_of(&[([0.0, 0.3125, 1.0], 9.8e-6)]);
    let worlds = [
        scaled(1.0, 1.0, 1.0),
        scaled(2.0, 2.0, 2.0),
        scaled(0.5, 0.5, 0.5),
        scaled(-2.0, 2.0, 2.0),
        scaled(16.0, 16.0, 16.0),
        scaled(1.0, 1.0, 4.0),
        scaled(-1.0, 1.0, 1.0),
    ];
    for kept in [true, false] {
        let (template, records, made) = shipped(&source, &worlds, kept);
        assert_ne!(template.positions, source.positions, "nothing was joined");
        for (id, world) in (2..).zip(&worlds) {
            let ships = match records.iter().find(|record| record.express_id == id) {
                Some(record) => {
                    let of = made.iter().find(|m| m.express_id == record.template_express_id).unwrap_or(&template);
                    placed(of, &record.transform)
                }
                None => corners(made.iter().find(|m| m.express_id == id).expect("the copy ships")),
            };
            let (moved, volume) = change(&source, world, &ships);
            assert!(moved <= 1e-4 && volume < 1e-6, "#{id}, kept {kept}: {moved} m, {volume} m3");
        }
        let shared: Vec<_> = records.iter().filter(|r| r.template_express_id == 1).map(|r| r.express_id).collect();
        assert_eq!(shared, [2, 4], "copies that are no larger share the template");
    }
}

/// The first step closed one floor of the template, 0.84 cm3. The second would close the
/// other, 0.86 cm3 more, and was refused. A mirrored copy is made from that template: asked
/// again it would close the second floor too.
#[test]
fn a_copy_of_a_template_is_not_joined_a_second_time_14824() {
    let source = cut_shape_of(&[([0.0, 0.96875, 1.0], 0.9e-6), ([2.0, 0.296875, 1.0], 9.8e-6)]);
    let mirrored = scaled(-1.0, 1.0, 1.0);
    let (template, records, made) = shipped(&source, &[mirrored], true);
    let (_, once) = change(&source, &scaled(1.0, 1.0, 1.0), &corners(&template));
    assert!(once > 0.8e-6 && once < 1e-6, "{once} m3");
    let [copy] = &made[..] else { panic!("{} meshes, {} records", made.len(), records.len()) };
    let (_, volume) = change(&source, &mirrored, &corners(copy));
    assert_eq!(volume, once);
}

/// Where joining changed nothing larger copies share as ever: the shape is closed, or its
/// gap is too wide.
#[test]
fn larger_copies_of_an_unchanged_shape_share_its_template_14824() {
    for low in [0.0, 1e-3] {
        let source = cut_shape_of(&[([0.0, 0.3125, 1.0], low)]);
        let (_, records, made) = shipped(&source, &[scaled(2.0, 2.0, 2.0), scaled(1.0, 1.0, 4.0)], true);
        assert_eq!((records.len(), made.len()), (2, 0));
    }
}
