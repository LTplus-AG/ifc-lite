// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;

fn state(matrix: [f64; 6]) -> PdfVectorGraphicsState {
    PdfVectorGraphicsState {
        model_metres_from_path: matrix,
        fill_rgb: [0.; 3],
        stroke_rgb: [0.; 3],
        line_width: 2.,
        line_cap: 1,
        line_join: 1,
        miter_limit: 10.,
        dash_lengths: vec![],
        dash_phase: 0.,
    }
}

fn transformed(matrix: [f64; 6], p: Point) -> Point {
    super::super::fill_paths::point(matrix, p).unwrap()
}

#[test]
fn issue_4406_round_caps_extend_outward_at_both_ends() {
    let mut remaining = 4_000_000;
    let result = rings(
        &[0., 0., 0., 1., 4., 0.],
        false,
        None,
        &state([1., 0., 0., 1., 0., 0.]),
        &mut remaining,
        0.01,
    )
    .unwrap();
    let bounds = result.rings[0].iter().fold(
        [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY],
        |[x0, y0, x1, y1], p| [x0.min(p[0]), y0.min(p[1]), x1.max(p[0]), y1.max(p[1])],
    );
    assert!(bounds[0] < -0.99 && bounds[1] < -0.99, "{bounds:?}");
    assert!(bounds[2] > 4.99 && bounds[3] > 0.99, "{bounds:?}");
}

#[test]
fn issue_4406_arc_chords_bound_metric_error_for_both_sweeps_and_affine_signs() {
    let centre = [2., -1.];
    let start = [3.25, -1.];
    let tolerance = 0.0001;
    for matrix in [
        [1., 0., 0., 1., 0., 0.],
        [2., 0.2, 0.5, 0.8, 3., 4.],
        [-1., 0.3, 0.4, 1.7, -2., 5.],
    ] {
        for sweep in [1.7, -1.7] {
            let mut remaining = 4_000_000;
            let points = arc(centre, start, sweep, &state(matrix), tolerance, &mut remaining).unwrap();
            let start_angle = (start[1] - centre[1]).atan2(start[0] - centre[0]);
            for i in 0..points.len() - 1 {
                let a = transformed(matrix, points[i]);
                let b = transformed(matrix, points[i + 1]);
                for sample in 0..=32 {
                    let t = f64::from(sample) / 32.;
                    let chord = add(scale(a, 1. - t), scale(b, t));
                    let angle = start_angle + sweep * (i as f64 + t) / (points.len() - 1) as f64;
                    let exact = transformed(matrix, add(centre, [1.25 * angle.cos(), 1.25 * angle.sin()]));
                    assert!(sub(chord, exact)[0].hypot(sub(chord, exact)[1]) <= tolerance);
                }
            }
        }
    }
}

#[test]
fn issue_4406_arc_refuses_when_affine_roundoff_exceeds_metric_allowance() {
    let mut remaining = 4_000_000;
    let error = arc(
        [0., 0.],
        [0.0001, 0.],
        std::f64::consts::PI,
        &state([1., 0., 0., 1., 50_000_000., 0.]),
        0.5e-9,
        &mut remaining,
    )
    .unwrap_err();
    assert!(error.contains("numerical precision"), "{error}");
}

#[test]
fn issue_4406_arc_charges_the_shared_budget_before_allocating_vertices() {
    let mut remaining = 0;
    let error = arc(
        [0., 0.],
        [1., 0.],
        std::f64::consts::PI,
        &state([1., 0., 0., 1., 0., 0.]),
        0.01,
        &mut remaining,
    )
    .unwrap_err();
    assert!(error.contains("shared work budget"), "{error}");
    assert_eq!(remaining, 0);
}

/// #14048: the outline computed every interior join three times (once for the
/// contour, twice more for the offset-advance check), charging round-join arcs
/// to the shared page budget three times over. The work charged for a closed
/// round-joined square must be its segments, each join once, the quadratic
/// topology certificate and the emitted vertices, and nothing else.
#[test]
fn issue_14048_each_round_join_is_charged_once_per_side() {
    let points = [[0., 0.], [4., 0.], [4., 4.], [0., 4.]];
    let state = state([1., 0., 0., 1., 0., 0.]);
    let tolerance = 0.01;
    let directions: Vec<_> = (0..4)
        .map(|i| direction(points[i], points[(i + 1) % 4]).unwrap())
        .collect();
    let mut joins = 0;
    for side in [1., -1.] {
        for i in 0..4 {
            let mut budget = u64::MAX;
            let corner = [points[i], directions[(i + 3) % 4], directions[i]];
            join(corner, side, state.line_width / 2., &state, tolerance, &mut budget).unwrap();
            joins += u64::MAX - budget;
        }
    }
    assert!(joins > 0, "the outer round joins charge their arcs");
    let mut remaining = 4_000_000;
    let commands = [0., 0., 0., 1., 4., 0., 1., 4., 4., 1., 0., 4., 4.];
    let result = rings(&commands, false, None, &state, &mut remaining, tolerance).unwrap();
    let vertices = result.rings.iter().map(Vec::len).sum::<usize>() as u64;
    assert_eq!(result.rings.len(), 2);
    assert_eq!(
        4_000_000 - remaining,
        4 * 32 + joins + 4 * vertices * vertices + vertices,
    );
}

// #13373: a close restores the subpath origin. A second close is inert,
// and the following line starts there, even under a reflection.
#[test]
fn reflected_closed_outline_keeps_its_hole_and_resumes_at_the_origin() {
    let mut style = state([-1., 0., 0., 1., 0., 0.]);
    style.line_cap = 0;
    style.line_join = 0;
    let commands = [
        0., 0., 0., 1., 8., 0., 1., 8., 8., 1., 0., 8., 4., 4., 1., -4., 0.,
    ];
    let solid = rings(&commands, false, None, &style, &mut 4_000_000, 0.01).unwrap();
    let [hole, outer, line] = solid.rings.as_slice() else {
        panic!("expected two square boundaries and one open stroke");
    };
    // Independent shoelace areas in model space: a 6x6 hole, a 10x10
    // exterior and a 4x2 butt-capped line.
    let area = |ring: &Ring2D| {
        ring.iter()
            .zip(ring.iter().cycle().skip(1))
            .map(|(a, b)| a[0] * b[1] - a[1] * b[0])
            .sum::<f64>() / 2.
    };
    assert_eq!([area(hole), area(outer), area(line)], [-36., 100., 8.]);
    assert!(line.contains(&[0., 1.]) && line.contains(&[4., -1.]));

    // A single on-interval covers both subpaths. The dash seam must use
    // the same closed boundary and leave the following open line intact.
    style.dash_lengths = vec![100., 1.];
    let dashed = rings(
        &commands, false, Some(PdfDashClosure::Joined), &style, &mut 4_000_000, 0.01,
    ).unwrap();
    assert_eq!(dashed.rings, solid.rings);
}
