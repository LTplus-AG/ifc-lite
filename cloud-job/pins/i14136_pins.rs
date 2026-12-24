//! SCRATCH, never committed: hosts as the pinned tests build them, with and without their openings.
#[allow(dead_code)]
#[path = "../tests/corpus/rtc_frame.rs"]
mod rtc_frame;
use ifc_lite_core::{EntityDecoder, EntityScanner};
use ifc_lite_geometry::{propagate_voids_to_parts, GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

fn voids(content: &str) -> FxHashMap<u32, Vec<u32>> {
    let mut idx: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let (mut scanner, mut decoder) = (EntityScanner::new(content), EntityDecoder::new(content));
    while let Some((id, name, start, end)) = scanner.next_entity() {
        if name == "IFCRELVOIDSELEMENT" {
            if let Ok(e) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(h), Some(o)) = (e.get_ref(4), e.get_ref(5)) { idx.entry(h).or_default().push(o); }
            }
        }
    }
    let _ = propagate_voids_to_parts(&mut idx, content, &mut decoder);
    idx
}

fn show(what: &str, id: u32, m: &Mesh) {
    let p = |i: u32| { let b = i as usize * 3; [0, 1, 2].map(|k| f64::from(m.positions[b + k])) };
    let (mut volume, mut area, mut spikes) = (0.0, 0.0, BTreeMap::new());
    let mut edges: FxHashMap<([i64; 3], [i64; 3]), (u32, u32)> = FxHashMap::default();
    let c = p(0);
    for t in m.indices.chunks_exact(3) {
        let q = [p(t[0]), p(t[1]), p(t[2])];
        let [a, b, d] = q.map(|x| [x[0] - c[0], x[1] - c[1], x[2] - c[2]]);
        let x = |a: [f64; 3], b: [f64; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        let s = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        let l = |a: [f64; 3]| (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
        let n = x(b, d); volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6.0; area += l(x(s(b, a), s(d, a))) / 2.0;
        let mut e = [l(s(a, b)), l(s(b, d)), l(s(d, a))]; e.sort_by(f64::total_cmp);
        if e[0] > 1e-6 && e[2] / e[0] > 50.0 { *spikes.entry(format!("{:.3}x{:.3}", e[0], e[1])).or_insert(0) += 1; }
        let k = q.map(|v| v.map(|c| (f64::from(c as f32) * 1.0e3).round() as i64));
        if k[0] == k[1] || k[1] == k[2] || k[2] == k[0] { continue; }
        for (a, b) in [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])] {
            let u = edges.entry((a.min(b), a.max(b))).or_insert((0, 0)); if a < b { u.0 += 1 } else { u.1 += 1 }
        }
    }
    // Axis-aligned hosts: the triangles on the four narrow outer sides, by the slice of the thickness they span.
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &i in &m.indices { for k in 0..3 { lo[k] = lo[k].min(p(i)[k]); hi[k] = hi[k].max(p(i)[k]); } }
    let across = (0..3).min_by(|&a, &b| (hi[a] - lo[a]).total_cmp(&(hi[b] - lo[b]))).unwrap();
    let mut narrow: BTreeMap<String, [u32; 2]> = BTreeMap::new();
    for t in m.indices.chunks_exact(3) {
        let q = [p(t[0]), p(t[1]), p(t[2])];
        for k in (0..3).filter(|&k| k != across) {
            for (side, at) in [("low", lo[k]), ("high", hi[k])] {
                if q.iter().all(|v| (v[k] - at).abs() < 1e-4) {
                    let span = |j: usize| q.iter().fold((f64::MAX, f64::MIN), |(a, b), v| (a.min(v[j]), b.max(v[j])));
                    let (s, l) = (span(across), span(3 - k - across));
                    let d = |a: usize, b: usize| (0..3).map(|j| (q[a][j] - q[b][j]).powi(2)).sum::<f64>().sqrt();
                    let mut e = [d(0, 1), d(1, 2), d(2, 0)]; e.sort_by(f64::total_cmp);
                    let c = narrow.entry(format!("{} {side}, {:.0}..{:.0} mm of the thickness, {:.2} m long", ["x", "y", "z"][k], (s.0 - lo[across]) * 1e3, (s.1 - lo[across]) * 1e3, l.1 - l.0)).or_default();
                    c[0] += 1; c[1] += u32::from(e[0] > 1e-6 && e[2] / e[0] > 50.0);
                }
            }
        }
    }
    if id == 417 { for (k, [n, spikes]) in &narrow { println!("    {what} side {k}: {n} triangles, {spikes} counted as spikes"); } }
    let open = edges.values().filter(|(f, r)| f != r).count(); let strict = edges.values().filter(|u| **u != (1, 1)).count();
    let mut h: u64 = 0xcbf29ce484222325;
    for w in m.positions.iter().map(|v| v.to_bits()).chain(m.indices.iter().copied()) { h = (h ^ u64::from(w)).wrapping_mul(0x100000001b3); }
    println!("#{id} {what}: tris {} verts {} open {open} strict {strict} volume {volume:.7} area {area:.5} spikes {} {spikes:?} hash {h:016x}",
        m.indices.len() / 3, m.positions.len() / 3, spikes.values().sum::<i32>());
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let content = std::fs::read_to_string(&a[0]).unwrap();
    let voids = voids(&content);
    let frame = rtc_frame::ModelFrame::new(&content);
    for id in a[2].split(',').map(|x| x.parse::<u32>().unwrap()) {
        let mut decoder = frame.decoder();
        let e = decoder.decode_by_id(id).unwrap();
        let router = |d: &mut EntityDecoder| if a[1] == "units" { GeometryRouter::with_units(&content, d) } else { frame.router(d) };
        let r = router(&mut decoder); show("with openings   ", id, &r.process_element_with_voids(&e, &mut decoder, &voids).unwrap());
        let r = router(&mut decoder); show("without openings", id, &r.process_element(&e, &mut decoder).unwrap());
    }
}
