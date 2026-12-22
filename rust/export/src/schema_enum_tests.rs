// SPDX-License-Identifier: MPL-2.0
use super::enum_member;

#[test]
fn enum_member_reads_only_enum_tokens() {
    assert_eq!(enum_member(" .turnstile. ").as_deref(), Some("TURNSTILE"));
    assert_eq!(enum_member("$"), None);
    assert_eq!(enum_member("'.X.'"), None);
    assert_eq!(enum_member(".."), None);
}

/// #14048: a comment the converter keeps before the `=` may hold a `(` or `=`,
/// and a comment may sit around any enum member: neither lets a member the
/// target lacks ride through.
#[test]
fn a_comment_in_the_head_or_around_a_member_is_trivia_14048() {
    let mut enums = super::EnumReconciliation::default();
    let door = |head: &str, member: &str| format!("{head}=IFCDOOR('g',$,'D',$,$,$,$,$,1.,1.,{member},$,$);");
    let want = |head: &str| format!("{head}=IFCDOOR('g',$,'D',$,'TURNSTILE',$,$,$,1.,1.,.USERDEFINED.,$,$);");
    assert_eq!(enums.apply(door("#5/* ( = */", ".TURNSTILE."), "IFC4"), want("#5/* ( = */"));
    assert_eq!(enums.apply(door("#6", "/* c */.TURNSTILE. "), "IFC4"), want("#6"));
    assert_eq!(enums.apply(door("#7", "/* c */.GATE."), "IFC4"), door("#7", "/* c */.GATE."), "a member it has stays as written");
    assert_eq!(enums.lost(), 0);
}
