// SPDX-License-Identifier: MPL-2.0
//! #14983: both generators of a point rim must have exact reverse mates.
use super::{pack, Buffers, Edge, Patch, Shell, P};
use nalgebra::Matrix4;

fn fan(chain: &[P], tip: P) -> Buffers {
    let mut points = chain.to_vec();
    let end = points.len() as u32;
    points.push(tip);
    let indices = (1..end).flat_map(|i| [i - 1, i, end]).collect();
    pack(&points, indices)
}

// An unrolled rectangle with eight intervals on each side. The source
// cylinder's fan supplies the generator paths, the mates supply the rims.
fn add_patch(faces: &mut Vec<Option<Buffers>>, offset: f64) -> Patch {
    let span = 0.125;
    let height = 2. * span;
    let at = |u: f64, z| P::new(u.cos(), u.sin(), z + offset);
    let mut paths = [const { Vec::new() }; 4];
    for i in 0..=8 {
        let t = f64::from(i) / 8.;
        paths[0].push(at(span * t, 0.));
        paths[1].push(at(span, height * t));
        paths[2].push(at(span * (1. - t), height));
        paths[3].push(at(0., height * (1. - t)));
    }
    let mut ring: Vec<_> = paths.iter().flat_map(|line| &line[..8]).copied().collect();
    ring.push(ring[0]);
    let index = faces.len();
    faces.push(Some(fan(&ring, at(span / 2., height / 2.))));
    let mut edges = Vec::new();
    for mut line in paths {
        edges.push(Edge {
            mate: faces.len(),
            from: line[0],
            to: line[8],
            circle: false,
            planar: false,
        });
        line.reverse();
        faces.push(Some(fan(&line, P::new(0., 0., offset))));
    }
    let mut world = Matrix4::identity();
    world[(2, 3)] = offset;
    Patch {
        index,
        point_rims: true,
        world,
        local: world.try_inverse().unwrap(),
        radius: 1.,
        start: 0.,
        span,
        reverse: false,
        edges,
    }
}

#[test]
fn invalid_point_generator_discards_every_staged_patch_14983() {
    let mut faces = Vec::new();
    let first = add_patch(&mut faces, 0.);
    let second = add_patch(&mut faces, 1.);
    let last = second.index;
    let shell = Shell(vec![first, second]);
    let mut valid = faces.clone();
    shell.clone().apply(&mut valid);
    for i in [0, last] {
        assert_ne!(valid[i], faces[i], "valid shell must replace both fans");
    }

    for side in [1, 3] {
        let edge = &shell.0[1].edges[side];
        let mut shortcut = faces.clone();
        // The opposite face skips the seven interior stations.
        shortcut[edge.mate] = Some(fan(&[edge.to, edge.from], P::origin()));
        let before = shortcut.clone();
        shell.clone().apply(&mut shortcut);
        assert_eq!(shortcut, before, "generator {side} lost its subdivisions");

        // All stations are present but the mate has the cylinder's winding.
        let mut reversed = faces.clone();
        for t in reversed[edge.mate].as_mut().unwrap().1.chunks_exact_mut(3) {
            t.swap(0, 1);
        }
        let before = reversed.clone();
        shell.clone().apply(&mut reversed);
        assert_eq!(reversed, before, "generator {side} has no reverse use");
    }
}
