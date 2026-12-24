// SPDX-License-Identifier: MPL-2.0
//! A replayable DATA section (#13837). Source slices already live for the
//! merge. Keep them in emission order, with one reference map per model and
//! owned text only where a record changed beyond reference renumbering.
use super::line_edit::rewrite_refs;
use std::{
    borrow::Cow,
    collections::HashMap,
    io::{self, Write},
};

const END: &str = "ENDSEC;\nEND-ISO-10303-21;\n";

/// Transfer ownership of a completed conversion to a string caller without
/// allocating a second file-sized buffer.
pub(super) enum Destination<'a> {
    Text(&'a mut String),
    Writer(&'a mut dyn Write),
}

impl Destination<'_> {
    pub(super) fn publish(self, mut text: String, body: &Body<'_>) -> io::Result<()> {
        match self {
            Self::Text(target) => {
                body.append(&mut text);
                text.push_str(END);
                *target = text;
            }
            Self::Writer(out) => {
                out.write_all(text.as_bytes())?;
                body.write(out)?;
                out.write_all(END.as_bytes())?;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Body<'a> {
    models: Vec<Section<'a>>,
}

#[derive(Default)]
struct Section<'a> {
    offset: u32,
    remap: HashMap<u32, u32>,
    records: Vec<&'a [u8]>,
    changes: HashMap<usize, String>,
}

pub(super) fn renumber<'a>(
    bytes: &'a [u8],
    offset: u32,
    remap: &HashMap<u32, u32>,
) -> Cow<'a, str> {
    if offset == 0 && remap.is_empty() {
        String::from_utf8_lossy(bytes)
    } else {
        Cow::Owned(rewrite_refs(bytes, offset, &|n| remap.get(&n).copied()))
    }
}

impl<'a> Body<'a> {
    pub(super) fn begin(&mut self, offset: u32) {
        self.models.push(Section {
            offset,
            ..Default::default()
        });
    }

    pub(super) fn push(&mut self, source: &'a [u8], replacement: Option<String>) {
        let section = self.models.last_mut().expect("begin precedes emit");
        if let Some(text) = replacement {
            section.changes.insert(section.records.len(), text);
        }
        section.records.push(source);
    }

    pub(super) fn end(&mut self, remap: HashMap<u32, u32>) {
        self.models.last_mut().expect("begin precedes end").remap = remap;
    }

    pub(super) fn last_model(&self) -> impl Iterator<Item = Cow<'_, str>> {
        self.models.last().into_iter().flat_map(|section| {
            (0..section.records.len()).map(|row| section.line(row))
        })
    }

    pub(super) fn generated(&mut self, line: String) {
        self.push(&[], Some(line));
    }

    pub(super) fn append(&self, out: &mut String) {
        for section in &self.models {
            section.append(out);
        }
    }

    pub(super) fn line(&self, model: usize, row: usize) -> Cow<'_, str> {
        self.models[model].line(row)
    }

    pub(super) fn replace(&mut self, model: usize, row: usize, text: String) {
        self.models[model].changes.insert(row, text);
    }

    /// Put `added` lines right after the row each stands under.
    pub(super) fn insert_after(&mut self, mut added: HashMap<(usize, usize), Vec<String>>) {
        for (model, section) in self.models.iter_mut().enumerate() {
            if !added.keys().any(|&(m, _)| m == model) {
                continue;
            }
            let mut changes = std::mem::take(&mut section.changes);
            for (row, record) in std::mem::take(&mut section.records).into_iter().enumerate() {
                if let Some(text) = changes.remove(&row) {
                    section.changes.insert(section.records.len(), text);
                }
                section.records.push(record);
                for line in added.remove(&(model, row)).unwrap_or_default() {
                    section.changes.insert(section.records.len(), line);
                    section.records.push(&[]);
                }
            }
        }
    }

    pub(super) fn rows(&self) -> impl Iterator<Item = ((usize, usize), Cow<'_, str>)> {
        self.models
            .iter()
            .enumerate()
            .flat_map(|(model, section)| {
                (0..section.records.len()).map(move |row| ((model, row), section.line(row)))
            })
            .filter(|(_, line)| !line.is_empty())
    }

    pub(super) fn lines(&self) -> impl Iterator<Item = Cow<'_, str>> {
        self.rows().map(|(_, line)| line)
    }

    fn write(&self, out: &mut dyn Write) -> io::Result<()> {
        for record in self.lines() {
            out.write_all(record.as_bytes())?;
            out.write_all(b"\n")?;
        }
        Ok(())
    }
}

impl Section<'_> {
    fn line(&self, row: usize) -> Cow<'_, str> {
        match self.changes.get(&row) {
            Some(text) => Cow::Borrowed(text.as_str()),
            None => renumber(self.records[row], self.offset, &self.remap),
        }
    }

    fn append(&self, out: &mut String) {
        for row in 0..self.records.len() {
            let line = self.line(row);
            if line.is_empty() {
                continue;
            }
            out.push_str(&line);
            out.push('\n');
        }
    }
}
