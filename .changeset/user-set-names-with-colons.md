---
"@ifc-lite/ifcx": minor
"@ifc-lite/export": patch
---

Properties written by `IfcxWriter` no longer replace each other when a set or property name contains `::`. A set name that contains `::`, ends in `:` or is empty is written in an escaped form, `user::::A%3A%3AB::C` for property `C` of `A::B`; every other key stays as it was. The new `parseUserKey` splits such keys.

Reading a `user::` key now ends the set name at the first `::` and keeps its spelling: `user::A::B::C` is property `B::C` of `User A`, where it was `C` of `User A B`, and `user::custom::X` belongs to `User custom`, where it was `User Custom`.
