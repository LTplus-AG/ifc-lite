// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::bounded_write::StreamedWrite;
use super::*;

/// A shape whose every word says which shape and which part it belongs to.
fn shape(id: usize, floats: usize, nidx: usize) -> (Vec<f32>, Vec<f32>, Vec<u32>) {
    let part = |salt: usize, n: usize| (0..n).map(move |i| (id * 31 + salt + i % 97) as f32);
    (
        part(1, floats).collect(),
        part(2, floats).map(|v| -v).collect(),
        (0..nidx).map(|i| (id * 7 + i % 89) as u32).collect(),
    )
}

/// Small shapes share blocks, a shape that no longer fits opens the next one, a
/// large shape between them gets its own, and every shape reads back unchanged.
#[test]
fn arena_reads_back_every_shape_across_blocks() {
    let mut sizes = vec![(30_000, 9_999); 40]; // about 70,000 words each
    sizes[5] = (300_000, 60_000);
    sizes[6] = (BLOCK_WORDS, 3);
    sizes.push((9, 3));
    let mut arena = ShapeArena::new(u64::MAX);
    let kept: Vec<_> = sizes
        .iter()
        .enumerate()
        .map(|(id, &(floats, nidx))| {
            let (p, n, i) = shape(id, floats, nidx);
            arena.push(&p, &n, &i)
        })
        .collect();
    for (id, (mesh, &(floats, nidx))) in kept.iter().zip(&sizes).enumerate() {
        let (p, n, i) = shape(id, floats, nidx);
        assert!(arena.parts(mesh) == (&p[..], &n[..], &i[..]), "shape {id} changed");
    }
    // 38 shapes at 14 to a block and a tiny one, plus the two large ones.
    assert_eq!(arena.blocks.len(), 5);
}

/// A planned mesh with the given shape key; `written` if it emits vertex data.
fn meta(key: u128, written: bool) -> StreamedMeshMeta {
    StreamedMeshMeta {
        express_id: 1,
        ifc_type: "IfcWall".into(),
        global_id: None,
        color: [1.0; 4],
        origin: [0.0; 3],
        nverts: 0,
        nidx: 0,
        local_min: [0.0; 3],
        local_max: [0.0; 3],
        key,
        write: written.then_some(StreamedWrite {
            pos_off: 0,
            norm_off: 0,
            idx_off: 0,
            vertex_offset: [0.0; 3],
            quant: None,
        }),
    }
}

/// Keep `count` shapes of about 70,000 words, 14 to a block, under keys `0..count`.
fn retain(count: usize) -> Retention {
    let mut retention = Retention::new(u64::MAX);
    for id in 0..count {
        let (p, n, i) = shape(id, 30_000, 9_999);
        retention.keep_parts(id as u128, &p, &n, &i);
    }
    retention
}

fn assert_unchanged(shapes: &FxHashMap<u128, RetainedMesh>, arena: &ShapeArena) {
    for (&key, mesh) in shapes {
        let (p, n, i) = shape(key as usize, 30_000, 9_999);
        assert!(arena.parts(mesh) == (&p[..], &n[..], &i[..]), "shape {key} changed");
    }
}

/// Occurrences of a mapped shape that write no vertex data are freed, and the
/// shapes that do are moved together unchanged.
#[test]
fn finish_frees_shapes_no_mesh_writes() {
    let retention = retain(56);
    assert_eq!(retention.arena.blocks.len(), 4);
    let metas: Vec<_> = (0..56).map(|id| meta(id, id % 7 == 0)).collect();
    let (shapes, arena) = retention.finish(&metas).expect("every written shape was kept");
    assert_eq!(shapes.len(), 8);
    assert_eq!(arena.blocks.len(), 1, "two shapes a block fit in one");
    assert_unchanged(&shapes, &arena);
}

/// A block mostly in use is not copied, next to one whose shapes do move.
#[test]
fn finish_keeps_blocks_in_use_where_they_are() {
    let retention = retain(42);
    let in_place = [retention.arena.blocks[0].as_ptr(), retention.arena.blocks[2].as_ptr()];
    let metas: Vec<_> = (0..42).map(|id| meta(id, !(15..28).contains(&id))).collect();
    let (shapes, arena) = retention.finish(&metas).expect("every written shape was kept");
    assert_eq!(shapes.len(), 29);
    assert_eq!(arena.blocks.len(), 3);
    for block in in_place {
        assert!(arena.blocks.iter().any(|b| b.as_ptr() == block), "a full block was copied");
    }
    assert_unchanged(&shapes, &arena);
}

/// Two written meshes of one shape and colour that differ only in their surface
/// finish share its key, and so one kept shape.
#[test]
fn finish_shares_one_shape_between_two_written_meshes() {
    let (shapes, arena) =
        retain(2).finish(&[meta(1, true), meta(1, true), meta(0, false)]).expect("kept");
    assert_eq!(shapes.keys().copied().collect::<Vec<_>>(), [1]);
    assert_unchanged(&shapes, &arena);
}

/// A written mesh whose shape is missing means a second meshing pass.
#[test]
fn finish_refuses_a_missing_shape() {
    assert!(retain(2).finish(&[meta(0, true), meta(9, true)]).is_none());
}

/// A shared block is never larger than the budget, and passing the budget frees
/// every block at once.
#[test]
fn blocks_stay_within_the_budget() {
    let (p, n, i) = shape(0, 9, 3);
    let budget = 64 * 1024;
    let mut retention = Retention::new(budget);
    retention.keep_parts(0, &p, &n, &i);
    assert_eq!(retention.arena.blocks.len(), 1);
    assert!(4 * retention.arena.blocks[0].capacity() as u64 <= budget);
    for key in 1..1000 {
        retention.keep_parts(key, &p, &n, &i);
    }
    assert!(retention.kept.is_none(), "1000 shapes pass 64 KiB");
    assert!(retention.arena.blocks.is_empty());
}
