// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::oracle::clipping::Edge;

// #7955, M5 round 3: FZK #67536 profile #67490 and plane #67511 produce
// adjacent f64 topology events by the vertex and three-plane formulas.
#[test]
fn issue_7955_fzk_adjacent_breakpoints_integrate_without_relaxing_accuracy() {
    let points = [[0.3, -0.3], [11.7, -0.3], [12., 0.], [0., 0.]];
    let host = ExtrudedHost {
        loops: vec![(true, (0..4).map(|i| Edge::Line(points[i], points[(i + 1) % 4])).collect())],
        frame: IDENTITY,
        direction: [0., 0., 1.],
        depth: 3.5,
        jacobian: 1.,
    };
    let plane = [0., 0.50000000000019, 0.866025403784329, 0.43301270189216456];
    let breaks = events::breakpoints(&host, &[plane]).unwrap();
    let a = 0.6732050807569754_f64;
    let b = 0.6732050807569755_f64;
    assert_eq!(a.to_bits() + 1, b.to_bits());
    assert!(breaks.windows(2).any(|span| span == [a, b]), "{breaks:?}");
    assert_eq!(a + (b - a) / 2., a);
    // Trapezoid area=3.51, first y moment=-0.522. The kept height is
    // (h-b*y)/q everywhere on this profile; integrate it analytically.
    let expected = (plane[3] * 3.51 + plane[1] * 0.522) / plane[2];
    let volume = section_volume(&host, &[([plane[0], plane[1], plane[2]], plane[3])])
        .expect("adjacent topology events must not reject the FZK section");
    assert!((volume - expected).abs() <= RELATIVE * expected, "{volume} != {expected}");
}

/// A span narrower than rounding has noise for a relative error; it must not stall the sum
/// (#7955: Snowdon #28109's adjacent-ULP span).
#[test]
fn issue_7955_sliver_span_with_noise_converges_absolutely() {
    let noise = |t: f64, _w: &mut usize| Some(1e-18 * (t * 1e30).sin().abs());
    let mut work = 1000;
    assert!(integrate(&noise, 0., 1e-14, 1e-13, &mut work).is_some());
    assert!(work > 0);
}

/// #14048 (B259): a purely linear host has no arc for a moving K-vertex to meet. The comb
/// below (1000 collinear edges, one plane) once walked every edge for every vertex pair and
/// ran out of its work budget, refusing a host that has only ~500 events.
#[test]
fn issue_14048_linear_host_spends_no_work_on_absent_arcs() {
    let n = 499;
    let bottom = (0..n).map(|k| Edge::Line([k as f64, 0.], [(k + 1) as f64, 0.]));
    let top = (0..n).rev().map(|k| Edge::Line([(k + 1) as f64, 1.], [k as f64, 1.]));
    let mut edges: Vec<Edge> = bottom.collect();
    edges.push(Edge::Line([n as f64, 0.], [n as f64, 1.]));
    edges.extend(top);
    edges.push(Edge::Line([0., 1.], [0., 0.]));
    assert_eq!(edges.len(), 1000);
    let host = ExtrudedHost { loops: vec![(true, edges)], frame: IDENTITY, direction: [0., 0., 1.], depth: 10., jacobian: 1. };
    // x + t <= 5: its events are where it passes the comb's teeth, t = 5 - x.
    let breaks = events::breakpoints(&host, &[[1., 0., 1., 5.]]).expect("a linear host's events fit the work budget");
    assert_eq!(breaks, [0., 1., 2., 3., 4., 5., 10.]);
}
