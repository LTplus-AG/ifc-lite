VIEWER_TEST_CONCURRENCY=2 TEST_PATTERN='georef|Georef|/geo/|restore-position|placement|Placement|olar|esium|dxf|pointCloudAl|SiteWork|/i18n/|LandXml|synthetic' pnpm --filter @ifc-lite/viewer test > "$TMPDIR/v" 2>&1; echo "RC $? viewer: $(grep -aE '^. (tests|pass|fail|cancelled|skipped) ' "$TMPDIR/v" | cut -c3- | tr '\n' ' ')"
for n in 'spaces generated from walls' 'a shared room gets the space' 'one undo removes the spaces'; do echo "RC - ran $(grep -acF "$n" "$TMPDIR/v") x $n"; done
grep -aE '^ *﹣' "$TMPDIR/v" | sed 's/^ */RC - skipped /' | cut -c1-150 | head -10
grep -a -A200 'failing tests' "$TMPDIR/v" | cut -c1-220 | head -200
