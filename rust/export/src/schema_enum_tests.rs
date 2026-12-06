// SPDX-License-Identifier: MPL-2.0
use super::enum_member;

#[test]
fn enum_member_reads_only_enum_tokens() {
    assert_eq!(enum_member(" .turnstile. ").as_deref(), Some("TURNSTILE"));
    assert_eq!(enum_member("$"), None);
    assert_eq!(enum_member("'.X.'"), None);
    assert_eq!(enum_member(".."), None);
}
