// SPDX-License-Identifier: MPL-2.0
//! The values this writer wrote as another whole number, or left out, checked
//! against the finished file (#14870): a conversion or a merge can still drop
//! the attribute or the whole record, and then there is nothing to report.
//! Twin of `changesInFile` (`packages/export/src/rounded-records.ts`).

use std::collections::{HashMap, HashSet};
use std::io::{self, Write};

use super::attrs::schema_names;
use super::lines::read_slots;

/// One value the export did not write as given (`ChangedValue`).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Changed {
    /// The record the value is in.
    pub(crate) record: u32,
    /// The attribute of that record, such as `NominalValue`.
    pub(crate) attribute: String,
    /// The whole number written, or `None` if the value was left out.
    pub(crate) written: Option<String>,
    pub(crate) message: String,
}

enum At {
    LineStart,
    Record,
    Elsewhere,
}

/// Hands a file on to `out` and keeps the records in `wanted`. Every writer
/// starts a record on a line of its own.
pub(crate) struct Finished<'w> {
    out: &'w mut dyn Write,
    wanted: HashSet<u32>,
    at: At,
    /// The current record so far, and whether it stands inside a string.
    text: Vec<u8>,
    quoted: bool,
    records: HashMap<u32, String>,
}

impl<'w> Finished<'w> {
    pub(crate) fn new(out: &'w mut dyn Write, wanted: HashSet<u32>) -> Self {
        Self { out, wanted, at: At::LineStart, text: Vec::new(), quoted: false, records: HashMap::new() }
    }

    /// The number of the record that starts in `text`, if it is wanted.
    fn id(&self) -> Option<u32> {
        let id = std::str::from_utf8(&self.text).ok()?.trim().strip_prefix('#')?.parse().ok()?;
        self.wanted.contains(&id).then_some(id)
    }

    fn watch(&mut self, bytes: &[u8]) {
        for &b in bytes {
            match self.at {
                At::Elsewhere if b == b'\n' => self.at = At::LineStart,
                At::Elsewhere => {}
                At::LineStart => match b {
                    b'\n' => self.text.clear(),
                    b'#' | b'0'..=b'9' | b' ' | b'\t' | b'\r' => self.text.push(b),
                    b'=' if self.id().is_some() => {
                        self.text.push(b);
                        self.quoted = false;
                        self.at = At::Record;
                    }
                    _ => {
                        self.text.clear();
                        self.at = At::Elsewhere;
                    }
                },
                At::Record => {
                    self.text.push(b);
                    self.quoted ^= b == b'\'';
                    if b == b';' && !self.quoted {
                        let text = String::from_utf8_lossy(&std::mem::take(&mut self.text)).into_owned();
                        let id = text.split_once('=').and_then(|(id, _)| id.trim().strip_prefix('#')?.parse().ok());
                        self.records.extend(id.map(|id: u32| (id, text)));
                        self.at = At::Elsewhere;
                    }
                }
            }
        }
    }

    /// The `changes` that are still in the file of `schema`, in the order given.
    pub(crate) fn keep(&self, changes: Vec<Changed>, schema: &str) -> Vec<Changed> {
        let schema = crate::schema_convert::canon(schema);
        let mut seen: HashMap<(u32, String, String), usize> = HashMap::new();
        changes
            .into_iter()
            .filter(|change| {
                let id = change.record;
                let Some(text) = self.records.get(&id) else { return false };
                // Named rather than hidden when the record cannot be read.
                let Some((ty, slots)) = read_slots(text) else { return true };
                let at = schema_names(&ty, schema).iter().position(|name| same_name(name) == same_name(&change.attribute));
                let Some(slot) = at.and_then(|at| slots.get(at)) else { return false };
                let Some(digits) = &change.written else { return slot.trim() == "$" };
                // A list can hold the number more than once: each change takes one.
                let taken = seen.entry((id, change.attribute.clone(), digits.clone())).or_default();
                *taken += 1;
                numbers(slot).filter(|n| n == digits).count() >= *taken
            })
            .collect()
    }
}

impl Write for Finished<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.out.write(bytes)?;
        if !self.wanted.is_empty() {
            self.watch(&bytes[..written]);
        }
        Ok(written)
    }

    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.out.write_all(bytes)?;
        if !self.wanted.is_empty() {
            self.watch(bytes);
        }
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

/// The one whole-number attribute with another name in IFC2X3:
/// `IfcStairFlight.NumberOfRiser`.
fn same_name(name: &str) -> &str {
    if name == "NumberOfRiser" { "NumberOfRisers" } else { name }
}

/// The words of `slot` outside its strings, a number being one of them.
fn numbers(slot: &str) -> impl Iterator<Item = &str> {
    slot.split('\'').step_by(2).flat_map(|part| {
        part.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '#' | '.' | '+' | '-')))
    })
}

#[cfg(test)]
#[path = "finished_tests.rs"]
mod tests;
