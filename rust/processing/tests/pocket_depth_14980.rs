//! EXPERIMENT for #14980, never merged: rows for `scripts/exp-14980.sh`.
#[path = "common/cast_in_pairs.rs"]
mod cast_in_pairs;
#[path = "common/host_volume.rs"]
mod host_volume;
#[path = "common/pocket_slab.rs"]
mod pocket_slab;
use pocket_slab::*;

fn show(what: &str, slab: &Slab) {
    let o = outcome(&slab.ifc());
    let wrong = slab.wrong_floors(&o.result);
    let first = wrong.first().map(|(k, a, f)| format!("#{k} {a:.0}->{f:.1}")).unwrap_or_default();
    let e = slab.expected();
    let ok = (e - o.volume).abs() < 1.0e-4 && o.failures == 0 && o.open_edges == 0 && wrong.is_empty();
    println!("ROW|{what}|{e:.4}|{:.4}|{}|{}|{} {first}|{}", o.volume, o.failures, o.open_edges, wrong.len(), if ok { "ok" } else { "BAD" });
}

fn at_floor(at: [f64; 2], floor: f64) -> Opening {
    Opening { plan: square(at, 500.0), floor }
}
fn pocket(at: [f64; 2]) -> Opening {
    at_floor(at, -150.0)
}
fn slab(holes: Vec<Rect>, openings: Vec<Opening>, turn: f64) -> Slab {
    Slab { plan: square([0.0, 0.0], 2500.0), holes, openings, step: 0.0, turn }
}
fn issue(turn: f64) -> Slab {
    slab(vec![square([0.0, 0.0], 500.0)], vec![pocket([0.0, -700.0]), pocket([0.0, 700.0]), pocket([700.0, 700.0])], turn)
}
fn grid(n: usize, hole: impl Fn(usize) -> bool, turn: f64) -> Slab {
    let at = |k: usize| (k as f64 - (n as f64 - 1.0) / 2.0) * 700.0;
    let mut slab = Slab { plan: square([0.0, 0.0], n as f64 * 700.0 + 400.0), holes: vec![], openings: vec![], step: 0.0, turn };
    for p in 0..n * n {
        let c = [at(p % n), at(p / n)];
        if hole(p) { slab.holes.push(square(c, 500.0)) } else { slab.openings.push(pocket(c)) }
    }
    slab
}

#[test]
fn trace() {
    show("traced", &issue(std::env::var("TRACE14980").ok().and_then(|t| t.parse().ok()).unwrap_or(33.0)));
}

#[test]
fn sweep() {
    for turn in 0..=90 {
        show(&format!("sweep {turn}"), &issue(f64::from(turn)));
    }
    for turn in [26.4, 26.6, 26.8, 27.5, 28.5, 44.5, 44.9, 45.1, 45.5, 61.5, 62.5, 63.2, 63.4, 63.6] {
        show(&format!("sweep {turn}"), &issue(turn));
    }
}

#[test]
fn shapes() {
    let hole = square([0.0, 0.0], 500.0);
    let [n, s, ne, sw, w, e] = [[0., 700.], [0., -700.], [700., 700.], [-700., -700.], [-700., 0.], [700., 0.]];
    let through = at_floor([0.0, 0.0], -450.0);
    for turn in [0.0, 33.0, 45.0] {
        let row = |what: &str, holes: Vec<Rect>, openings: Vec<Opening>| show(&format!("{what} {turn}"), &slab(holes, openings, turn));
        row("file order NSE", vec![hole], vec![pocket(n), pocket(s), pocket(ne)]);
        row("hole and pocket N swapped", vec![square(n, 500.0)], vec![pocket(s), pocket([0.0, 0.0]), pocket(ne)]);
        row("mirrored", vec![hole], vec![pocket(n), pocket(s), pocket(sw)]);
        row("east and west", vec![hole], vec![pocket(e), pocket(w), pocket([-700.0, 700.0])]);
        row("all eight", vec![hole], (0..9).filter(|k| *k != 4).map(|k| pocket([700.0 * ((k % 3) as f64 - 1.0), 700.0 * ((k / 3) as f64 - 1.0)])).collect());
        row("hole as opening first", vec![], vec![through, pocket(s), pocket(n), pocket(ne)]);
        row("hole as opening last", vec![], vec![pocket(s), pocket(n), pocket(ne), through]);
        row("pockets over the hole's edge", vec![hole], vec![pocket([800., 800.]), pocket([0., 400.]), pocket([0., -400.])]);
        row("one pocket over the hole's edge", vec![hole], vec![pocket([800., 800.]), pocket([100., 300.])]);
        row("pocket around the hole", vec![square([0., 0.], 300.0)], vec![pocket([800., 800.]), pocket([0., 0.])]);
        row("pockets against the hole", vec![hole], vec![pocket([800., 800.]), pocket([0., 500.]), pocket([0., -500.])]);
        row("pockets side by side", vec![hole], vec![pocket([400., 700.]), pocket([-100., 700.]), pocket([-600., 700.])]);
        row("pockets overlapping", vec![hole], vec![pocket([400., 700.]), pocket([100., 600.])]);
        row("thin floor", vec![hole], [n, s, ne].map(|at| at_floor(at, -370.0)).to_vec());
        row("flush through", vec![hole], [n, s, ne].map(|at| at_floor(at, -400.0)).to_vec());
        row("over the slab's edge", vec![hole], vec![pocket([1250., 700.]), pocket([-1250., -700.]), at_floor([-1250., 700.], -400.0), at_floor([700., -1250.], -450.0)]);
        let step = |what: &str, openings: Vec<Opening>| show(&format!("{what} {turn}"), &Slab { step: 200.0, ..slab(vec![], openings, turn) });
        step("step: flush through the thin part", vec![at_floor([-700., 0.], -400.0), at_floor([700., 0.], -400.0)]);
        step("step: flush across the edge", vec![at_floor([100., 0.], -400.0)]);
        step("step: flush across the edge, far side", vec![at_floor([-100., 700.], -400.0)]);
        step("step: past the thin part across the edge", vec![at_floor([0., 0.], -450.0)]);
        step("step: flush through both", vec![at_floor([0., 0.], -600.0), at_floor([-700., 700.], -600.0)]);
    }
}

#[test]
fn five() {
    for turn in [0.0, 33.0] {
        for r in 0..5 {
            show(&format!("5x5 every fifth from {r}, {turn}"), &grid(5, |p| p % 5 == r, turn));
            show(&format!("5x5 knight {r}, {turn}"), &grid(5, |p| (p % 5 + 2 * (p / 5)) % 5 == r, turn));
        }
    }
}

#[test]
fn twelve() {
    show("12x12 knight 33", &grid(12, |p| (p % 12 + 2 * (p / 12)) % 5 == 0, 33.0));
    show("12x12 every fifth 33", &grid(12, |p| p % 5 == 0, 33.0));
}

#[test]
fn pairs() {
    use cast_in_pairs::*;
    let high: &[Block] = &[[[-250., 50.], [-250., 250.], [-300., -88.]], [[-50., 250.], [-200., 200.], [-280., -68.]]];
    let low: &[Block] = &[[[-250., 50.], [-250., 250.], [-300., -88.]], [[-50., 250.], [-200., 200.], [-320., -108.]]];
    for places in [1, 6, 8, 12] {
        for (name, blocks) in [("high", high), ("low", low)] {
            let cast = Cast { plate: Plate::Slab, thickness: 400.0, places, turn: 33.0, blocks };
            let (o, e) = (cast_in_pairs::outcome(&cast.ifc()), cast.expected());
            let ok = (e - o.volume).abs() < 1.0e-4 && o.failures == 0 && o.open_edges == 0;
            println!("ROW|pairs {name} {places}|{e:.4}|{:.4}|{}|{}|-|{}", o.volume, o.failures, o.open_edges, if ok { "ok" } else { "BAD" });
        }
    }
}
