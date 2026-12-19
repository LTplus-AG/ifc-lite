// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Conservative PDF dash qualification and construction-space expansion.
//!
//! Dash distances live beside line width in the path's construction space.
//! Runs are therefore split before the complete paint-time affine is applied.
use super::flatten::charge;

type Point = [f64; 2];
const MAX_DASH_RUNS: usize = 1024;

/// Preparation may call a dashed stroke convertible only when the planner can
/// preserve its semantics. Straight open and closed subpaths are supported;
/// curves remain reportable omissions.
pub(super) fn supported(commands: &[f64], _close_last: bool, pattern: &[f64]) -> bool {
    if pattern.is_empty() || pattern.iter().any(|length| *length <= 0.) {
        return false;
    }
    let mut cursor = 0;
    while cursor < commands.len() {
        match commands[cursor] {
            0. | 1. => cursor += 3,
            2. | 3. => return false,
            4. => cursor += 1,
            _ => return false,
        }
    }
    true
}

/// The effective even pattern: PDF repeats an odd dash array once.
fn even(pattern: &[f64]) -> Vec<f64> {
    let mut effective = pattern.to_vec();
    if effective.len() % 2 == 1 {
        effective.extend_from_slice(pattern);
    }
    effective
}

/// Pattern index and its remaining length at the start of a subpath. Phase is
/// normalized over the cycle of `pattern`, which callers pass already in its
/// effective even form.
fn start(pattern: &[f64], phase: f64) -> (usize, f64) {
    let cycle: f64 = pattern.iter().sum();
    let mut offset = phase.rem_euclid(cycle);
    let mut index = 0;
    while offset >= pattern[index] {
        offset -= pattern[index];
        index = (index + 1) % pattern.len();
    }
    (index, pattern[index] - offset)
}

/// Length of the closed ring through `points`, closing edge included.
fn perimeter(points: &[Point]) -> f64 {
    (0..points.len())
        .map(|i| {
            let [a, b] = [points[i], points[(i + 1) % points.len()]];
            (b[0] - a[0]).hypot(b[1] - a[1])
        })
        .sum()
}

/// Visit each straight subpath as `(points, closed)`. After `h` the current
/// point only starts a new subpath if a segment follows. Qualification and
/// expansion share this walk, so they always see the same subpaths.
fn walk(
    commands: &[f64],
    close_last: bool,
    mut visit: impl FnMut(&[Point], bool) -> Result<(), String>,
) -> Result<(), String> {
    let mut points = Vec::new();
    let mut just_closed = false;
    let mut cursor = 0;
    while cursor < commands.len() {
        match commands[cursor] {
            0. => {
                visit(&points, false)?;
                points.clear();
                points.push([commands[cursor + 1], commands[cursor + 2]]);
                cursor += 3;
                just_closed = false;
            }
            1. => {
                points.push([commands[cursor + 1], commands[cursor + 2]]);
                cursor += 3;
                just_closed = false;
            }
            4. => {
                if !just_closed {
                    visit(&points, true)?;
                }
                points.truncate(1);
                cursor += 1;
                just_closed = true;
            }
            _ => return Err("Planner invariant: unsupported dashed PDF path reached expansion".into()),
        }
    }
    if just_closed {
        Ok(())
    } else {
        visit(&points, close_last)
    }
}

/// A capped closed dash whose first on interval covers the whole perimeter has
/// coincident, independently capped ends. The general open-stroke contour is
/// self-touching there, so this remains an explicit topology omission until it
/// has a dedicated multi-ring decomposition.
pub(super) fn has_capped_loop(
    commands: &[f64],
    close_last: bool,
    pattern: &[f64],
    phase: f64,
) -> bool {
    let (index, first_on_left) = start(&even(pattern), phase);
    let mut found = false;
    // An unsupported opcode ends the walk early; `supported` refuses those
    // paths before any seam check runs.
    let _ = walk(commands, close_last, |points, closed| {
        if index % 2 == 1 || !closed || points.len() < 2 {
            return Ok(());
        }
        let points = if points.first() == points.last() {
            &points[..points.len() - 1]
        } else {
            points
        };
        let perimeter = perimeter(points);
        let error = 32.
            * f64::EPSILON
            * perimeter.abs().max(first_on_left.abs())
            * points.len() as f64;
        found |= perimeter.is_finite()
            && (perimeter <= first_on_left || (perimeter - first_on_left).abs() <= error);
        Ok(())
    });
    found
}

/// Check the expanded coordinates, after the planner's own boundary snaps.
/// A geometry error belongs to the planner. Running out of preparation work
/// must refuse the page here: the planner starts with a fresh allowance.
pub(super) fn has_coincident_caps(
    commands: &[f64],
    close_last: bool,
    pattern: &[f64],
    phase: f64,
    join_seam: bool,
    round_cap: bool,
    remaining: &mut u64,
) -> Result<bool, String> {
    if !join_seam && has_capped_loop(commands, close_last, pattern, phase) {
        return Ok(true);
    }
    let effective = even(pattern);
    let mut found = false;
    walk(commands, close_last, |points, closed| {
        let Some(first) = points.first().filter(|_| closed && !found) else {
            return Ok(());
        };
        found = if points.iter().all(|p| p == first) {
            // PDF 32000 8.5.3.2 paints a degenerate closed subpath as a dot
            // under round caps. Expansion has no run for it, so the planner
            // would drop that dot silently.
            round_cap
        } else {
            let n = points.len() as f64;
            let ring = perimeter(points);
            let magnitude = points.iter().flatten().fold(0_f64, |m, c| m.max(c.abs()));
            // Interpolation rounds coordinates. Only the length sum accumulates
            // error across edges. Neither comparison depends on the unused
            // part of the pattern, which can be much larger than the page.
            let endpoint_error = 4. * f64::EPSILON * magnitude;
            let length_error = n * (endpoint_error + 4. * f64::EPSILON * ring);
            // A run that folds back at a hairpin vertex can also end where it
            // started; only one that wraps the whole ring has coincident caps.
            let meets = |run: &DashRun| match run.points.as_slice() {
                [a, _, .., b] if !run.closed => {
                    let length: f64 = run
                        .points
                        .windows(2)
                        .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
                        .sum();
                    (b[0] - a[0]).hypot(b[1] - a[1]) <= endpoint_error && ring - length <= length_error
                }
                _ => false,
            };
            match subpath(points, true, join_seam, &effective, phase, remaining) {
                Ok(runs) => runs.iter().any(meets),
                Err(DashError::Geometry(_)) => false,
                Err(DashError::Budget(_)) => return Err("PDF dash seam checks exceed shared work budget".into()),
            }
        };
        Ok(())
    })?;
    Ok(found)
}

enum DashError {
    Budget(String),
    Geometry(&'static str),
}

#[derive(Debug, PartialEq)]
pub(super) struct DashRun {
    pub points: Vec<Point>,
    pub closed: bool,
}

fn point_at(a: Point, b: Point, distance: f64, length: f64) -> Point {
    let t = distance / length;
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

fn finish(run: &mut Vec<Point>, runs: &mut Vec<Vec<Point>>) -> Result<(), DashError> {
    if run.len() > 1 {
        if runs.len() == MAX_DASH_RUNS {
            return Err(DashError::Geometry("PDF dashed stroke exceeds 1024 visible run pieces"));
        }
        runs.push(std::mem::take(run));
    }
    run.clear();
    Ok(())
}

/// Expand one polyline. Pattern state resets at each PDF subpath and is
/// continuous across its vertices. For a closed subpath the closing edge is
/// traversed too, and visible pieces meeting across the closure seam are joined.
fn subpath(
    points: &[Point], closed: bool, join_seam: bool, pattern: &[f64], phase: f64,
    remaining: &mut u64,
) -> Result<Vec<DashRun>, DashError> {
    let points = if closed && points.len() > 1 && points.first() == points.last() {
        &points[..points.len() - 1]
    } else {
        points
    };
    if points.len() < 2 {
        return Ok(vec![]);
    }
    let cycle: f64 = pattern.iter().sum();
    if !cycle.is_finite() || cycle <= 0. {
        return Err(DashError::Geometry("PDF dash cycle exceeds numeric range"));
    }
    let (mut pattern_index, mut dash_left) = start(pattern, phase);
    let starts_on = pattern_index % 2 == 0;
    let mut run = Vec::new();
    let segment_count = points.len() - usize::from(!closed);
    let mut raw_runs = Vec::new();
    let mut decisions = 0_u64;
    for i in 0..segment_count {
        let [a, b] = [points[i], points[(i + 1) % points.len()]];
        let length = (b[0] - a[0]).hypot(b[1] - a[1]);
        if !length.is_finite() || length == 0. {
            return Err(DashError::Geometry("PDF dashed stroke has a zero-length segment"));
        }
        let mut travelled = 0.;
        while travelled < length {
            // Charge before each output decision. Tiny patterns over long
            // segments terminate on the shared page budget without allocating
            // an attacker-controlled number of runs.
            charge(remaining, 8).map_err(DashError::Budget)?;
            decisions = decisions.saturating_add(1);
            let segment_left = length - travelled;
            // `dash_left` and `segment_left` arrive through independent chains
            // of floating-point subtraction. At a mathematical dash boundary
            // on a vertex they can differ by a few ulps (for example a 0.2/0.1
            // pattern around a 0.075 square). Without snapping inside the
            // propagated error envelope, that residue becomes a microscopic
            // extra run and changes a seam cap into a join. The second check
            // refuses inputs whose progress itself is smaller than the error
            // envelope: snapping those would choose topology without evidence.
            let scale = length
                .abs()
                .max(cycle.abs())
                .max(dash_left.abs())
                .max(segment_left.abs());
            let progress_error = 32. * f64::EPSILON * scale * decisions as f64;
            let coincident_boundary = (dash_left - segment_left).abs() <= progress_error;
            if coincident_boundary
                && progress_error * 4. >= dash_left.abs().min(segment_left.abs())
            {
                return Err(DashError::Geometry("PDF dash boundary is unresolved at numeric precision"));
            }
            let step = if coincident_boundary {
                segment_left
            } else {
                dash_left.min(segment_left)
            };
            if step <= 0. || travelled + step == travelled {
                return Err(DashError::Geometry("PDF dash cannot advance at numeric precision"));
            }
            let start = point_at(a, b, travelled, length);
            travelled += step;
            let end = if travelled >= length { b } else { point_at(a, b, travelled, length) };
            if pattern_index % 2 == 0 {
                if run.last() != Some(&start) {
                    run.push(start);
                }
                if run.last() != Some(&end) {
                    run.push(end);
                }
            }
            dash_left = if coincident_boundary { 0. } else { dash_left - step };
            let boundary = dash_left <= 0. || dash_left + step == step;
            if boundary {
                if pattern_index % 2 == 0 {
                    finish(&mut run, &mut raw_runs)?;
                }
                pattern_index = (pattern_index + 1) % pattern.len();
                dash_left = pattern[pattern_index];
            }
        }
    }
    finish(&mut run, &mut raw_runs)?;

    let ends_on = pattern_index % 2 == 0 && dash_left < pattern[pattern_index];
    if closed && join_seam && starts_on && ends_on && !raw_runs.is_empty() {
        if raw_runs.len() == 1 {
            return Ok(vec![DashRun { points: raw_runs.pop().unwrap(), closed: true }]);
        }
        let first = raw_runs.remove(0);
        let last = raw_runs.last_mut().unwrap();
        if last.last() == first.first() {
            last.extend(first.into_iter().skip(1));
        } else {
            last.extend(first);
        }
    }
    Ok(raw_runs.into_iter().map(|points| DashRun { points, closed: false }).collect())
}

/// Split all straight subpaths into their visible on-runs. An odd pattern
/// is repeated once as required by PDF, and phase is normalized over that
/// effective even cycle.
pub(super) fn expand(
    commands: &[f64], close_last: bool, join_seam: bool, pattern: &[f64], phase: f64,
    remaining: &mut u64,
) -> Result<Vec<DashRun>, String> {
    if pattern.is_empty() || pattern.iter().any(|length| !length.is_finite() || *length <= 0.) {
        return Err("Planner invariant: unsupported PDF dash pattern reached expansion".into());
    }
    let effective = even(pattern);
    let mut runs = Vec::new();
    walk(commands, close_last, |points, closed| {
        let next = subpath(points, closed, join_seam, &effective, phase, remaining)
            .map_err(|error| match error {
                DashError::Budget(message) => message,
                DashError::Geometry(message) => message.into(),
            })?;
        append_subpath(&mut runs, next)
    })?;
    Ok(runs)
}

fn append_subpath(runs: &mut Vec<DashRun>, mut next: Vec<DashRun>) -> Result<(), String> {
    if runs.len() + next.len() > MAX_DASH_RUNS {
        return Err("PDF dashed stroke exceeds 1024 visible run pieces".into());
    }
    runs.append(&mut next);
    Ok(())
}

#[cfg(test)]
#[path = "dashes_tests.rs"]
mod tests;
