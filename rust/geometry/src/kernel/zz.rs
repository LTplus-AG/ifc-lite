//! temporary measurement, not for merging
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::cell::Cell;
pub const N: usize = 16;
pub const NAMES: [&str; N] = ["weld_select","weld_face_visits","broad_pairs","cross_pairs","insert_calls","insert_scan","recover_scan","predict_sum","triangulate_pts","ray_or_surface_scan","classify","retri_total","mixed_build","mixed_prop","arrange_pairs","trip_site"];
static T: [AtomicU64; N] = [const { AtomicU64::new(0) }; N];
static C: [AtomicU64; N] = [const { AtomicU64::new(0) }; N];
static PEAK: [AtomicU64; N] = [const { AtomicU64::new(0) }; N];
static CHARGE: AtomicU64 = AtomicU64::new(0);
static ESC: AtomicU64 = AtomicU64::new(0);
static INC: AtomicU64 = AtomicU64::new(0);
thread_local! { static OP: [Cell<u64>; N] = const { [const { Cell::new(0) }; N] }; }
pub struct Timer(usize, std::time::Instant);
pub fn time(i: usize) -> Timer { Timer(i, std::time::Instant::now()) }
impl Drop for Timer { fn drop(&mut self) { T[self.0].fetch_add(self.1.elapsed().as_nanos() as u64, Relaxed); } }
#[inline] pub fn add(i: usize, n: usize) { let v = OP.with(|o| { let v = o[i].get() + n as u64; o[i].set(v); v }); if v > PEAK[i].load(Relaxed) { PEAK[i].fetch_max(v, Relaxed); } }
pub fn fold(esc: u64, inc: u64) { ESC.fetch_max(esc, Relaxed); INC.fetch_max(inc, Relaxed); OP.with(|o| for i in 0..N { let v = o[i].replace(0); C[i].fetch_add(v, Relaxed); }); }
pub fn report(tag: &str) {
    super::budget::zz_fold();
    let mut s = format!("ZZ {tag} esc_peak={} inc_peak={} elem_peak={}", ESC.swap(0, Relaxed).max(super::budget::peak()), INC.swap(0, Relaxed), super::budget::element_peak());
    for i in 0..N { let (t, c, p) = (T[i].swap(0, Relaxed), C[i].swap(0, Relaxed), PEAK[i].swap(0, Relaxed)); if t + c > 0 { s += &format!(" | {} {}ms sum={c} peak={p}", NAMES[i], t / 1_000_000); } }
    let _ = &CHARGE; println!("{s}");
}
