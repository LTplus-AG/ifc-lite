// SPDX-License-Identifier: MPL-2.0

use std::collections::{HashMap, HashSet};

use super::base::{Prop, PsetAttachment};

#[derive(Clone)]
pub(crate) enum MemberEdit {
    Set(Prop),
    Remove,
}

pub(crate) struct AttachedSet {
    pub(crate) relationships: HashSet<Option<u32>>,
    members: HashSet<String>,
    pub(crate) edits: Vec<(String, MemberEdit)>,
}

#[derive(Default)]
pub(crate) struct AttachmentOwnership {
    pub(crate) attached: HashMap<u32, AttachedSet>,
    pub(crate) pending: Vec<(String, MemberEdit)>,
    pub(crate) enabled: bool,
    replaced: bool,
}

fn record(edits: &mut Vec<(String, MemberEdit)>, name: String, edit: MemberEdit) {
    if let Some((_, old)) = edits.iter_mut().find(|(member, _)| *member == name) {
        *old = edit;
    } else {
        edits.push((name, edit));
    }
}

impl AttachmentOwnership {
    pub(crate) fn delete_set(&mut self) {
        self.attached.clear();
        self.pending.clear();
        self.replaced = false;
    }

    pub(crate) fn replace_set(&mut self) {
        self.delete_set();
        self.enabled = false;
        self.replaced = true;
    }

    pub(crate) fn attach(&mut self, (set, rel): PsetAttachment, members: HashSet<String>) {
        if self.replaced {
            return;
        }
        self.enabled = true;
        let attachment = self.attached.entry(set).or_insert_with(|| AttachedSet {
            relationships: HashSet::new(),
            members,
            edits: Vec::new(),
        });
        attachment.relationships.insert(rel);
    }

    pub(crate) fn reconcile(&mut self, current: &[PsetAttachment]) -> Vec<u32> {
        let indexes: HashSet<_> = current.iter().copied().collect();
        self.attached.retain(|set, state| {
            state.relationships.retain(|rel| indexes.contains(&(*set, *rel)));
            !state.relationships.is_empty()
        });
        let mut seen = HashSet::new();
        current.iter().map(|(set, _)| *set)
            .filter(|set| self.attached.contains_key(set) && seen.insert(*set)).collect()
    }

    pub(crate) fn apply_pending(&mut self, order: &[u32]) {
        if !order.is_empty() {
            for (name, edit) in std::mem::take(&mut self.pending) {
                self.edit(name, edit, order);
            }
        }
    }

    pub(crate) fn edit(&mut self, name: String, edit: MemberEdit, order: &[u32]) {
        let removal = matches!(edit, MemberEdit::Remove);
        let target = order.iter().find(|&&id| {
            let set = &self.attached[&id];
            set.edits.iter().find(|(member, _)| *member == name)
                .map_or_else(|| set.members.contains(&name), |(_, edit)| !matches!(edit, MemberEdit::Remove))
        }).or_else(|| if removal { None } else { order.first() });
        if let Some(id) = target {
            if let Some(set) = self.attached.get_mut(id) {
                record(&mut set.edits, name, edit);
            }
        } else if removal {
            self.pending.retain(|(member, _)| *member != name);
        } else {
            record(&mut self.pending, name, edit);
        }
    }
}
