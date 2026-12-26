// SPDX-License-Identifier: MPL-2.0
//! Tracks populated attributes lost when upgrading IFC2X3 schedule and order
//! records (`IfcScheduleTimeControl`, `IfcMove`, `IfcOrderAction`,
//! `IfcTimeSeriesSchedule`, `IfcProjectOrderRecord`) to IFC4 / IFC4X3.
//!
//! Follows #11326: an unset (`$`, `*`, or comment-only) slot lost nothing and
//! is never counted or named in a warning. Twin of TypeScript
//! `packages/export/src/schema-converter-legacy-losses.ts`.

use crate::schema_convert::holds_value;

const COUNT: usize = 5;

fn any_set(args: &[String], indices: &[usize]) -> bool {
    indices.iter().any(|&i| args.get(i).is_some_and(|v| holds_value(v)))
}

fn join_list(parts: &[&str]) -> String {
    match parts {
        [] => String::new(),
        [only] => (*only).to_owned(),
        [head @ .., last] => format!("{} and {last}", head.join(", ")),
    }
}

fn slot_mask(entity_type: &str, args: &[String]) -> Option<(usize, u8)> {
    match entity_type {
        "IFCSCHEDULETIMECONTROL" => Some((
            0,
            u8::from(any_set(args, &[5, 6, 7, 8, 9, 10, 11, 12, 19]))
                | (u8::from(any_set(args, &[13, 14, 15, 16, 17, 20, 21])) << 1)
                | (u8::from(any_set(args, &[18])) << 2)
                | (u8::from(any_set(args, &[22])) << 3),
        )),
        "IFCMOVE" => Some((
            1,
            u8::from(any_set(args, &[10]))
                | (u8::from(any_set(args, &[11])) << 1)
                | (u8::from(any_set(args, &[12])) << 2),
        )),
        "IFCORDERACTION" => Some((2, u8::from(any_set(args, &[10])))),
        "IFCTIMESERIESSCHEDULE" => Some((
            3,
            u8::from(any_set(args, &[5]))
                | (u8::from(any_set(args, &[6])) << 1)
                | (u8::from(any_set(args, &[7])) << 2),
        )),
        "IFCPROJECTORDERRECORD" => Some((
            4,
            u8::from(any_set(args, &[6])) | (u8::from(any_set(args, &[5])) << 1),
        )),
        _ => None,
    }
}

fn describe(index: usize, mask: u8) -> (&'static str, String, &'static str, bool) {
    match index {
        0 => {
            let mut parts = Vec::with_capacity(4);
            if mask & 1 != 0 { parts.push("dates"); }
            if mask & 2 != 0 { parts.push("durations"); }
            if mask & 4 != 0 { parts.push("criticality"); }
            if mask & 8 != 0 { parts.push("progress"); }
            let plural = parts.len() > 1 || (mask & 3) != 0;
            ("IfcScheduleTimeControl record(s) were not converted: the ", join_list(&parts), " of their tasks", plural)
        }
        1 => {
            let mut parts = Vec::with_capacity(2);
            if mask & 3 == 3 { parts.push("the places they move from and to"); }
            else if mask & 1 != 0 { parts.push("the place they move from"); }
            else if mask & 2 != 0 { parts.push("the place they move to"); }
            if mask & 4 != 0 { parts.push("their punch lists"); }
            let plural = parts.len() > 1 || mask & 3 == 3 || mask & 4 != 0;
            ("IfcMove record(s) were written as IfcTask: ", join_list(&parts), "", plural)
        }
        2 => ("IfcOrderAction record(s) were written as IfcTask: ", "their action IDs".to_owned(), "", true),
        3 => {
            let mut parts = Vec::with_capacity(3);
            if mask & 1 != 0 { parts.push("their dates"); }
            if mask & 2 != 0 { parts.push("their type"); }
            if mask & 4 != 0 { parts.push("the link to their time series"); }
            let plural = parts.len() > 1 || mask & 1 != 0;
            ("IfcTimeSeriesSchedule record(s) were not converted: ", join_list(&parts), "", plural)
        }
        _ => {
            let mut parts = Vec::with_capacity(2);
            if mask & 1 != 0 { parts.push("their type"); }
            if mask & 2 != 0 { parts.push("the list of their orders"); }
            ("IfcProjectOrderRecord record(s) were not converted: ", join_list(&parts), "", parts.len() > 1)
        }
    }
}

#[derive(Default)]
pub(crate) struct LegacyScheduleLosses {
    counts: [usize; COUNT],
    masks: [u8; COUNT],
}

impl LegacyScheduleLosses {
    /// Record an upgraded IFC2X3 entity if any of its target-less own slots holds a value.
    pub(crate) fn record(&mut self, entity_type: &str, args: &[String]) {
        if let Some((index, mask)) = slot_mask(entity_type, args) {
            if mask != 0 {
                self.counts[index] += 1;
                self.masks[index] |= mask;
            }
        }
    }

    /// One line per affected legacy type, naming only the attribute groups populated in the source.
    pub(crate) fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        for index in 0..COUNT {
            let count = self.counts[index];
            if count == 0 { continue; }
            let (intro, phrase, suffix, plural) = describe(index, self.masks[index]);
            let verb = if plural { "are" } else { "is" };
            out.push(format!("{count} {intro}{phrase}{suffix} {verb} missing from the exported file."));
        }
        out
    }
}

#[cfg(test)]
#[path = "schema_schedule_times_tests.rs"]
mod tests;
