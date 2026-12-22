// SPDX-License-Identifier: MPL-2.0
//! Which `IfcBuildingStorey` of a later model is which storey of the first.
//! Twin of `packages/export/src/merged-storey-match.ts`; both are held to
//! `rust/export/tests/fixtures/merged_storey_match_vectors.json`.
//!
//! 1. A storey that repeats a GlobalId is that storey, if each model has the
//!    GlobalId on one storey only. It is not when the two agree in neither name
//!    nor height and another storey of the matched building agrees in both: two
//!    projects from one template share GlobalIds without sharing storeys.
//!    `ByName` leaves the heights out of that.
//! 2. Otherwise it only matches inside its own building: the first model's
//!    building its building was matched to. A building kept apart keeps its
//!    storeys. An IFC4X3 facility counts as a building.
//! 3. Names go first, for every storey, before any height is looked at. Where a
//!    building repeats a name, the pairs closest in height go first; of equally
//!    close ones the lower storey, then the lesser GlobalId.
//!    Unless the names are shifted ("Level 0" to "Level 2" against "Level 1" to
//!    "Level 3"): heights place more storeys of the building than names do, and
//!    a storey without a namesake, in either model, stands where one is whose
//!    namesake is at another height. There, a name only counts where the heights
//!    do not contradict it. An even count keeps the names, and warns.
//! 4. Of the rest, two storeys are one when each is the other's single nearest,
//!    at most [`STOREY_TOLERANCE_METRES`] apart. "Nearest" looks at matched
//!    storeys too, so a storey never falls through to the next floor. A tie
//!    matches nothing.

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
};

use super::spatial::StoreyMergeStrategy;

/// Below a floor height, and a length: the same in a metre and a millimetre file.
const STOREY_TOLERANCE_METRES: f64 = 0.5;
/// Heights this close are equal: unit conversion rounds the last digits.
const HEIGHT_NOISE_METRES: f64 = 1e-6;
/// The least difference a warning shows, since it gives heights to the millimetre.
const SHOWN_METRES: f64 = 1e-3;

/// One storey as the matcher compares it.
pub(super) struct StoreyRow {
    pub(super) id: u32,
    pub(super) guid: Option<String>,
    /// Lowercased; an empty Name is none.
    pub(super) name: Option<String>,
    /// The Name as written, for warnings.
    pub(super) label: Option<String>,
    pub(super) metres: Option<f64>,
    /// The nearest building or facility above it, else the model's only one.
    pub(super) building: Option<u32>,
}

#[derive(Default)]
pub(super) struct ModelStoreys {
    pub(super) rows: Vec<StoreyRow>,
    /// How many buildings and facilities the model declares.
    pub(super) buildings: usize,
}

/// What [`match_storeys`] found, by id.
pub(super) struct StoreyMatches {
    /// Later storey to first storey.
    pub(super) pairs: Vec<(u32, u32)>,
    /// What a warning says of a later storey that joined one at another height.
    pub(super) moved: Vec<(u32, String)>,
}

fn height_gap(a: &StoreyRow, b: &StoreyRow) -> f64 {
    a.metres.zip(b.metres).map_or(f64::INFINITY, |(a, b)| (a - b).abs())
}

fn same_height(a: &StoreyRow, b: &StoreyRow) -> bool {
    height_gap(a, b) <= STOREY_TOLERANCE_METRES + HEIGHT_NOISE_METRES
}

fn same_name(a: &StoreyRow, b: &StoreyRow) -> bool {
    a.name.is_some() && a.name == b.name
}

/// To the micrometre, so unit conversion does not decide an order; an unknown
/// height is last.
fn rounded(metres: Option<f64>) -> f64 {
    metres.map_or(f64::INFINITY, |metres| (metres / HEIGHT_NOISE_METRES + 0.5).floor())
}

/// The order in which name pairs are joined. No two records' order in a file
/// decides it.
fn closest_first(p: (&StoreyRow, &StoreyRow), q: (&StoreyRow, &StoreyRow)) -> Ordering {
    let by = |p: Option<f64>, q: Option<f64>| rounded(p).total_cmp(&rounded(q));
    let by_guid = |p: &StoreyRow, q: &StoreyRow| p.guid.is_none().cmp(&q.guid.is_none()).then_with(|| p.guid.cmp(&q.guid));
    by(Some(height_gap(p.0, p.1)), Some(height_gap(q.0, q.1)))
        .then_with(|| by(p.1.metres, q.1.metres))
        .then_with(|| by(p.0.metres, q.0.metres))
        .then_with(|| by_guid(p.1, q.1))
        .then_with(|| by_guid(p.0, q.0))
}

fn describe(row: &StoreyRow) -> String {
    let label = row.label.as_ref().map_or("unnamed".to_string(), |label| format!("\"{label}\""));
    // Halves round up, as in JavaScript; adding zero turns -0 into 0.
    format!("{label} ({} m)", (row.metres.unwrap_or_default() * 1000.0 + 0.5).floor() / 1000.0 + 0.0)
}

/// Values by GlobalId. A GlobalId given twice says nothing about which value is
/// meant, so it is left out.
pub(super) fn by_unique_guid<T>(items: impl Iterator<Item = (Option<String>, T)>) -> HashMap<String, T> {
    let mut found: HashMap<String, Option<T>> = HashMap::new();
    for (guid, item) in items {
        if let Some(guid) = guid {
            found.entry(guid).and_modify(|seen| *seen = None).or_insert(Some(item));
        }
    }
    found.into_iter().filter_map(|(guid, item)| Some((guid, item?))).collect()
}

/// The index of the one storey nearest to `row` and within tolerance, or none
/// when two tie for it.
fn single_nearest(row: &StoreyRow, among: &[StoreyRow], comparable: impl Fn(&StoreyRow) -> bool) -> Option<usize> {
    let (mut nearest, mut gap, mut runner_up) = (None, f64::INFINITY, f64::INFINITY);
    for (i, other) in among.iter().enumerate().filter(|(_, other)| comparable(other)) {
        let distance = height_gap(row, other);
        if distance < gap {
            (nearest, runner_up, gap) = (Some(i), gap, distance);
        } else if distance < runner_up {
            runner_up = distance;
        }
    }
    nearest.filter(|_| gap <= STOREY_TOLERANCE_METRES + HEIGHT_NOISE_METRES && runner_up - gap > HEIGHT_NOISE_METRES)
}

/// The pairs joined so far, by row index; each storey joins at most once.
struct Joined {
    first_of: Vec<Option<usize>>,
    taken: HashSet<usize>,
}

impl Joined {
    fn is_free(&self, a: usize, b: usize) -> bool {
        self.first_of[a].is_none() && !self.taken.contains(&b)
    }

    fn join(&mut self, a: usize, b: usize) {
        if self.is_free(a, b) {
            self.first_of[a] = Some(b);
            self.taken.insert(b);
        }
    }

    fn release(&mut self, a: usize, b: usize) {
        self.first_of[a] = None;
        self.taken.remove(&b);
    }
}

/// The name pairs (gap, later, first) to give up because their building's names
/// are shifted (rule 3). `standing` pairs every later storey with the first
/// model's storey it stands at.
fn shifted_names(named: &[(f64, usize, usize)], standing: &[(usize, usize)], first: &[StoreyRow], joined: &Joined) -> Vec<(usize, usize)> {
    let known = || named.iter().filter(|(gap, ..)| gap.is_finite());
    let clashing: Vec<(usize, usize)> =
        known().filter(|(gap, ..)| *gap > STOREY_TOLERANCE_METRES + HEIGHT_NOISE_METRES).map(|&(_, i, j)| (i, j)).collect();
    let shifted = |building: Option<u32>| {
        let stands = || standing.iter().filter(|&&(_, j)| first[j].building == building);
        let displaced = stands().any(|&(i, j)| clashing.iter().any(|&(a, b)| {
            (b == j && joined.first_of[i].is_none()) || (a == i && !joined.taken.contains(&j))
        }));
        displaced && stands().count() > known().filter(|&&(_, _, j)| first[j].building == building).count()
    };
    clashing.iter().copied().filter(|&(_, j)| shifted(first[j].building)).collect()
}

/// Match `later`'s storeys to `first`'s, each at most once.
/// `building_of` is the first model's building a later one was matched to.
pub(super) fn match_storeys(
    first: &ModelStoreys,
    later: &ModelStoreys,
    strategy: StoreyMergeStrategy,
    building_of: impl Fn(u32) -> Option<u32>,
) -> StoreyMatches {
    let mut joined = Joined { first_of: vec![None; later.rows.len()], taken: HashSet::new() };
    // A model without buildings leaves no choice only against a model with one.
    let same_building = |a: &StoreyRow, b: &StoreyRow| match (a.building, b.building) {
        (Some(a), Some(b)) => building_of(a) == Some(b),
        (None, None) => true,
        (None, Some(_)) => later.buildings == 0 && first.buildings == 1,
        (Some(_), None) => first.buildings == 0 && later.buildings == 1,
    };

    let mut by_name: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, b) in first.rows.iter().enumerate() {
        if let Some(name) = &b.name {
            by_name.entry(name).or_default().push(i);
        }
    }

    let by_guid = |rows: &[StoreyRow]| by_unique_guid(rows.iter().enumerate().map(|(i, row)| (row.guid.clone(), i)));
    let first_by_guid = by_guid(&first.rows);
    let name_only = strategy == StoreyMergeStrategy::ByName;
    for (guid, i) in by_guid(&later.rows) {
        let Some(&j) = first_by_guid.get(&guid) else { continue };
        let (a, b) = (&later.rows[i], &first.rows[j]);
        let is_another = !same_name(a, b)
            && (name_only || !same_height(a, b))
            && first
                .rows
                .iter()
                .any(|other| same_building(a, other) && same_name(a, other) && (name_only || same_height(a, other)));
        if !is_another {
            joined.join(i, j);
        }
    }

    let by_guid: Vec<bool> = joined.first_of.iter().map(Option::is_some).collect();
    let taken_by_guid = joined.taken.clone();
    // The first model's storey that a later one stands at: each is the other's single nearest.
    let stands_at = |i: usize| {
        let j = single_nearest(&later.rows[i], &first.rows, |b| same_building(&later.rows[i], b))?;
        let nearest = single_nearest(&first.rows[j], &later.rows, |a| same_building(a, &first.rows[j]));
        (nearest == Some(i)).then_some(j)
    };

    if strategy != StoreyMergeStrategy::ByElevation {
        let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
        for (i, a) in later.rows.iter().enumerate() {
            for &j in a.name.as_deref().and_then(|name| by_name.get(name)).into_iter().flatten() {
                let b = &first.rows[j];
                if joined.is_free(i, j) && same_building(a, b) {
                    pairs.push((height_gap(a, b), i, j));
                }
            }
        }
        pairs.sort_by(|p, q| closest_first((&later.rows[p.1], &first.rows[p.2]), (&later.rows[q.1], &first.rows[q.2])));
        pairs.retain(|&(_, i, j)| {
            let joins = joined.is_free(i, j);
            joined.join(i, j);
            joins
        });
        if strategy != StoreyMergeStrategy::ByName {
            let rows = (0..later.rows.len()).filter(|&i| !by_guid[i]);
            let standing: Vec<_> = rows.filter_map(|i| Some((i, stands_at(i)?))).filter(|(_, j)| !taken_by_guid.contains(j)).collect();
            for (i, j) in shifted_names(&pairs, &standing, &first.rows, &joined) {
                joined.release(i, j);
            }
        }
    }

    if strategy != StoreyMergeStrategy::ByName {
        for i in 0..later.rows.len() {
            if joined.first_of[i].is_some() {
                continue;
            }
            if let Some(j) = stands_at(i) {
                joined.join(i, j);
            }
        }
    }

    // A repeated GlobalId says which storey is meant, and `ByName` rules heights out.
    let (mut pairs, mut moved) = (Vec::new(), Vec::new());
    for (i, a) in later.rows.iter().enumerate() {
        let Some(b) = joined.first_of[i].map(|j| &first.rows[j]) else { continue };
        pairs.push((a.id, b.id));
        let gap = height_gap(a, b);
        let differs = if same_name(a, b) { !same_height(a, b) } else { gap >= SHOWN_METRES - HEIGHT_NOISE_METRES };
        if strategy != StoreyMergeStrategy::ByName && !by_guid[i] && gap.is_finite() && differs {
            moved.push((a.id, format!("{} into {}", describe(a), describe(b))));
        }
    }
    StoreyMatches { pairs, moved }
}

/// The most storeys [`moved_storeys_warning`] names.
const NAMED_IN_WARNING: usize = 10;

/// The warning for all [`StoreyMatches::moved`] of a merge, if any.
pub(super) fn moved_storeys_warning(moved: &[String]) -> Option<String> {
    let named = &moved[..moved.len().min(NAMED_IN_WARNING)];
    let more = if moved.len() > named.len() { format!("; and {} more", moved.len() - named.len()) } else { String::new() };
    (!moved.is_empty()).then(|| format!(
        "{} storey(s) were merged into a storey of the first model at another height, and their elements are now listed there: {}{more}.",
        moved.len(),
        named.join("; ")
    ))
}
