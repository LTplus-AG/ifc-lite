//! Looks for the smallest slab with a wrong volume at 33 degrees (#14976).
//! Not for the repository.
#[path = "common/cast_in_pairs.rs"]
mod cast_in_pairs;
#[path = "common/host_volume.rs"]
mod host_volume;
use cast_in_pairs::{Block, Cast, HOST, SLAB};
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use std::collections::BTreeMap;
use std::time::Instant;

const DEEP: [f64; 2] = [-300.0, -88.0];
const fn pair(second: [f64; 2]) -> [Block; 2] {
    [[[-250.0, 50.0], [-250.0, 250.0], DEEP], [[-50.0, 250.0], [-200.0, 200.0], second]]
}

struct Got { volume: f64, failures: u64, open: usize, shells: Vec<f64>, work: String }

fn run(content: &str) -> Got {
    run_host(content, HOST)
}

fn run_host(content: &str, host: u32) -> Got {
    let pool = rayon::ThreadPoolBuilder::new().num_threads(1).build().unwrap();
    let (result, work) = pool.install(|| {
        ifc_lite_geometry::opening_perf_trace::take();
        let result = process(content.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
        (result, serde_json::to_value(ifc_lite_geometry::opening_perf_trace::take()).unwrap())
    });
    let (mut volume, mut open, mut shells) = (0.0, 0, Vec::new());
    for m in result.meshes.iter().filter(|m| m.express_id == host) {
        volume += signed_volume(&m.positions, &m.indices);
        open += open_edges(&m.positions, &m.indices, Key::Bits);
        shells.extend(shell_volumes(&m.positions, &m.indices));
    }
    let keep = |v: &serde_json::Value| match v {
        serde_json::Value::Array(a) => a.iter().any(|x| x.as_u64() != Some(0)),
        v => v.as_u64() != Some(0),
    };
    let work = work.as_object().unwrap().iter()
        .filter(|(k, v)| !k.starts_with("ringSimplifier") && !k.contains("riangles") && keep(v))
        .map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(" ");
    Got { volume: volume.abs(), failures: result.stats.total_csg_failures, open, shells, work }
}

/// Volume of every connected shell, corners joined by their stored bits.
fn shell_volumes(positions: &[f32], indices: &[u32]) -> Vec<f64> {
    let mut ids: BTreeMap<[u32; 3], usize> = BTreeMap::new();
    let point: Vec<usize> = positions.chunks_exact(3).map(|p| {
        let next = ids.len();
        *ids.entry([p[0], p[1], p[2]].map(|x| (x + 0.0).to_bits())).or_insert(next)
    }).collect();
    let mut parent: Vec<usize> = (0..ids.len()).collect();
    fn root(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x { parent[x] = parent[parent[x]]; x = parent[x]; }
        x
    }
    for t in indices.chunks_exact(3) {
        let [a, b, c] = [0, 1, 2].map(|k| root(&mut parent, point[t[k] as usize]));
        parent[a.max(b)] = a.min(b);
        let (a, c) = (root(&mut parent, a), root(&mut parent, c));
        parent[a.max(c)] = a.min(c);
    }
    let mut shells: BTreeMap<usize, Vec<u32>> = BTreeMap::new();
    for t in indices.chunks_exact(3) {
        shells.entry(root(&mut parent, point[t[0] as usize])).or_default().extend(t);
    }
    shells.values().map(|t| signed_volume(positions, t)).collect()
}

/// The file with the openings at `places` only: the others void nothing.
fn only(cast: &Cast, places: &[usize]) -> String {
    cast.ifc().lines().filter(|l| match l.split_once("=IFCRELVOIDSELEMENT") {
        Some((id, _)) => places.contains(&((id[1..].parse::<usize>().unwrap() - 1_093) / 100)),
        None => true,
    }).map(|l| format!("{l}\n")).collect()
}

fn expected(cast: &Cast, places: usize) -> f64 {
    let whole = Cast { blocks: &[], ..*cast }.expected();
    whole - (whole - cast.expected()) / (cast.places * cast.places) as f64 * places as f64
}

fn show(what: &str, cast: &Cast, places: &[usize], detail: bool) -> f64 {
    let (from, want) = (Instant::now(), expected(cast, places.len()));
    let got = run(&only(cast, places));
    let off = got.volume - want;
    println!("P {what} {} pairs: want {want:.4} got {:.4} off {off:+.4} = {:+.2} overlaps, {} failures, {} open, {} shells, {:.1}s",
        places.len(), got.volume, off / 0.00768, got.failures, got.open, got.shells.len(), from.elapsed().as_secs_f64());
    if detail { println!("P   work {}", got.work); }
    off
}

/// Drop openings while the volume stays wrong.
fn shrink(what: &str, cast: &Cast, end: Instant) -> Vec<usize> {
    let wrong = |places: &[usize]| {
        let got = run(&only(cast, places));
        (got.volume - expected(cast, places.len())).abs() > 0.004
    };
    let mut kept: Vec<usize> = (0..cast.places * cast.places).collect();
    let mut chunk = kept.len() / 2;
    while chunk > 0 && Instant::now() < end {
        let (mut at, mut dropped) = (0, false);
        while at < kept.len() && Instant::now() < end {
            let mut fewer = kept.clone();
            fewer.drain(at..(at + chunk).min(kept.len()));
            if !fewer.is_empty() && wrong(&fewer) {
                kept = fewer;
                dropped = true;
            } else {
                at += chunk;
            }
        }
        println!("P {what}: chunks of {chunk} leave {} pairs", kept.len());
        if !dropped || chunk > 1 { chunk /= 2; }
    }
    println!("P {what}: smallest {kept:?} of {} x {}", cast.places, cast.places);
    kept
}

#[test]
fn probe() {
    let minutes = std::env::var("MINUTES").ok().and_then(|m| m.parse::<u64>().ok()).unwrap_or(10);
    let end = Instant::now() + std::time::Duration::from_secs(60 * minutes);
    let (same, up, down) = (pair(DEEP), pair([-280.0, -68.0]), pair([-320.0, -108.0]));
    let slab = |blocks| Cast { turn: 33.0, blocks, ..SLAB };
    let kinds: [(&str, Cast); 3] = [("same", slab(&same)), ("up", slab(&up)), ("down", slab(&down))];
    // Whole files: the volume of their one wall.
    if let Ok(files) = std::env::var("FILES") {
        for file in files.split(',') {
            let text = std::fs::read_to_string(file).unwrap();
            let line = text.lines().find(|l| l.contains("=IFCWALL")).unwrap();
            let got = run_host(&text, line[1..line.find('=').unwrap()].parse().unwrap());
            println!("P {} volume {:.5}, {} failures, {} open", file.rsplit('/').next().unwrap(), got.volume, got.failures, got.open);
        }
        return;
    }
    // A fixed set of places, to ask other switches or commits about it.
    if let Ok(ask) = std::env::var("ASK") {
        for one in ask.split(';').filter(|a| !a.is_empty()) {
            let part: Vec<&str> = one.split(':').collect();
            let (_, cast) = kinds.iter().find(|(n, _)| *n == part[0]).unwrap();
            let cast = Cast { places: part[1].parse().unwrap(), ..*cast };
            let places: Vec<usize> = part[2].split(',').map(|p| p.parse().unwrap()).collect();
            show(part[0], &cast, &places, true);
        }
        return;
    }
    let mut asked = String::new();
    for (name, cast) in &kinds {
        let sizes: &[usize] = if *name == "same" { &[8, 9, 10, 11, 12] } else { &[6, 7, 8, 9] };
        for &places in sizes {
            if Instant::now() > end { break; }
            let cast = Cast { places, ..*cast };
            let all: Vec<usize> = (0..places * places).collect();
            if show(&format!("{name} {places} x {places}"), &cast, &all, true).abs() < 0.004 { continue; }
            let share = end.saturating_duration_since(Instant::now()) / if *name == "down" { 1 } else { 2 };
            let kept = shrink(name, &cast, Instant::now() + share);
            show(&format!("{name} smallest"), &cast, &kept, true);
            let got = run(&only(&cast, &kept));
            println!("P   shells {}", got.shells.iter().map(|v| format!("{v:.5}")).collect::<Vec<_>>().join(" "));
            asked += &format!("{name}:{places}:{};", kept.iter().map(usize::to_string).collect::<Vec<_>>().join(","));
            break;
        }
    }
    println!("ASK {asked}");
}
