// SPDX-License-Identifier: MPL-2.0
//! Which `IfcBuildingStorey` of a later model is which storey of the first.
//! Twin of `packages/export/src/merged-storey-match.ts`; both are held to
//! `rust/export/tests/fixtures/merged_storey_match_vectors.json`.
//!
//! 1. A storey that repeats a GlobalId is that storey.
//! 2. Otherwise it only matches inside its own building: the first model's
//!    building its building was unified with. A building kept apart keeps its
//!    storeys.
//! 3. Names go first, for every storey, before any height is looked at. Where a
//!    building repeats a name, the pairs closest in height go first.
//! 4. Of the rest, two storeys are one when each is the other's single nearest,
//!    at most [`STOREY_TOLERANCE_METRES`] apart. "Nearest" looks at matched
//!    storeys too, so a storey never falls through to the next floor. A tie
//!    matches nothing.

use std::collections::{HashMap, HashSet};

use super::spatial::StoreyMergeStrategy;

/// Below a floor height, and a length: the same in a metre and a millimetre file.
const STOREY_TOLERANCE_METRES: f64 = 0.5;
/// Heights this close are equal: unit conversion rounds the last digits.
const HEIGHT_NOISE_METRES: f64 = 1e-6;

/// One storey as the matcher compares it.
pub(super) struct StoreyRow {
    pub(super) id: u32,
    pub(super) guid: Option<String>,
    /// Lowercased; an empty Name is none.
    pub(super) name: Option<String>,
    pub(super) metres: Option<f64>,
    /// The nearest `IfcBuilding` above it, else the model's only one.
    pub(super) building: Option<u32>,
}

#[derive(Default)]
pub(super) struct ModelStoreys {
    pub(super) rows: Vec<StoreyRow>,
    /// How many buildings the model declares.
    pub(super) buildings: usize,
}

fn height_gap(a: &StoreyRow, b: &StoreyRow) -> f64 {
    a.metres.zip(b.metres).map_or(f64::INFINITY, |(a, b)| (a - b).abs())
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
}

/// Match `later`'s storeys to `first`'s, each at most once: (later id, first id).
/// `building_of` is the first model's building a later one was unified with.
pub(super) fn match_storeys(
    first: &ModelStoreys,
    later: &ModelStoreys,
    strategy: StoreyMergeStrategy,
    building_of: impl Fn(u32) -> Option<u32>,
) -> Vec<(u32, u32)> {
    let mut joined = Joined { first_of: vec![None; later.rows.len()], taken: HashSet::new() };
    // A model without buildings leaves no choice only against a model with one.
    let same_building = |a: &StoreyRow, b: &StoreyRow| match (a.building, b.building) {
        (Some(a), Some(b)) => building_of(a) == Some(b),
        (None, None) => true,
        (None, Some(_)) => later.buildings == 0 && first.buildings == 1,
        (Some(_), None) => first.buildings == 0 && later.buildings == 1,
    };

    let mut by_guid: HashMap<&str, usize> = HashMap::new();
    let mut by_name: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, b) in first.rows.iter().enumerate() {
        if let Some(guid) = &b.guid {
            by_guid.entry(guid).or_insert(i);
        }
        if let Some(name) = &b.name {
            by_name.entry(name).or_default().push(i);
        }
    }

    for (i, a) in later.rows.iter().enumerate() {
        if let Some(&b) = a.guid.as_deref().and_then(|guid| by_guid.get(guid)) {
            joined.join(i, b);
        }
    }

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
        // Stable, so equal gaps keep record order, as in TypeScript.
        pairs.sort_by(|p, q| p.0.total_cmp(&q.0));
        for (_, i, j) in pairs {
            joined.join(i, j);
        }
    }

    if strategy != StoreyMergeStrategy::ByName {
        for (i, a) in later.rows.iter().enumerate() {
            if joined.first_of[i].is_some() {
                continue;
            }
            let Some(j) = single_nearest(a, &first.rows, |b| same_building(a, b)) else { continue };
            let b = &first.rows[j];
            if single_nearest(b, &later.rows, |a| same_building(a, b)) == Some(i) {
                joined.join(i, j);
            }
        }
    }

    let first_of = joined.first_of.iter().enumerate();
    first_of.filter_map(|(i, b)| Some((later.rows[i].id, first.rows[(*b)?].id))).collect()
}
