#!/bin/bash
J=$(cd "$(dirname "$0")" && pwd)
SRC="packages/export/src packages/create/src packages/cli/src packages/sdk/src apps/viewer/src rust/export/src"
L=$(mktemp -d); has() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$1"; }
pick() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$1" | grep -aE '^ *(Tests|Test Files) +[0-9]|^. (tests|pass|fail|skipped) [0-9]|^test result' | tr -s ' ' | tr '\n' ' ' | cut -c1-300; }
green() { local n=$1 d=$2; shift 2; (cd "$d" && "$@") > "$L/$n" 2>&1; local c=$?; echo "RESULT $n exit=$c $(pick "$L/$n")"; [ $c = 0 ] || sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/$n" | grep -aE -A8 '^ *(FAIL|×|✖) |AssertionError|error TS|^error' | head -60; }
fell() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/r-$1" | grep -aE '^ *(×|FAIL) |^test .*FAILED$|^error' | sort -u | cut -c1-150 | sed "s/^ */RESULT   fell: $1: /" | head -${2:-2}; }
red() { local n=$1 d=$2; shift 2; if git diff --quiet HEAD -- $SRC; then echo "RESULT without-$n: NOTHING WAS CHANGED"; return; fi
  (cd "$d" && "$@") > "$L/r-$n" 2>&1; local c=$?; echo "RESULT without-$n exit=$c (must not be 0) $(pick "$L/r-$n")"; fell "$n"; git checkout -q HEAD -- $SRC; }
B=db3bea1b14160e0d53e9be9a7a6675aab11807be; O=beb8d9457a42dce35526e3f1eca060ba1cf84e58; has $B; has $O; E=packages/export; Q=$E/src/quantity-count-value.ts
# Three tests as corrected in the bundle, so that each is green with the fix.
KT=9a4ad8d8675ae2a4a22c5a09b5b7b2ec62d4f6d7; has $KT
git checkout -q $KT -- apps/viewer/src/sdk/adapters/export-adapter-step.warnings.test.ts $E/src/quantity-count-value.test.ts packages/sdk/src/headless/export-warnings.test.ts \
  && git -c user.name=cloud-check -c user.email=cloud-check@invalid -c core.hooksPath=/dev/null commit -q -m tests && echo "RESULT with 3 tests of the bundle: $(git diff --name-only HEAD~1 | wc -l) files" || { echo "RESULT tests of the bundle not taken"; exit 1; }
for p in export sdk cli; do green types-$p packages/$p pnpm run typecheck; done
green tests-export $E pnpm exec vitest run src/quantity src/step src/merged src/changed src/rounded src/schema-converter
green tests-sdk packages/sdk pnpm exec vitest run src/headless
green tests-cli packages/cli pnpm exec vitest run src/commands/export
green tests-viewer apps/viewer env TEST_PATTERN=export-adapter pnpm run test
sed -i "s/return getWholeTypedSlots('IFCQUANTITYCOUNT', schema).has(COUNT_VALUE_SLOT);/return false;/" $Q; red ts-14817 $E pnpm exec vitest run src/quantity-count-value.test.ts
sed -i '/countSchema: targetSchema,/d' $E/src/merged-bake.ts; red ts-14817-merge $E pnpm exec vitest run src/quantity-count-value.test.ts
sed -i "s/return (target === 'IFC2X3' || target === 'IFC4') \&\& type.*/return false;/" $E/src/quantity-number-omission.ts; red ts-14882 $E pnpm exec vitest run src/quantity-number-omission.test.ts
git checkout -q $O -- $E/src/step-exporter.ts; red ts-14882-retyped $E pnpm exec vitest run src/quantity-number-omission.test.ts
git checkout -q $O -- $E/src/step-serialization.ts $E/src/step-attribute-serializers.ts; red ts-14817-slot $E pnpm exec vitest run src/quantity-count-value.test.ts
git checkout -q $B -- packages/cli/src/commands/export.ts packages/cli/src/output.ts; red cli-14882 packages/cli pnpm exec vitest run src/commands/export-step-warnings.test.ts
git checkout -q $B -- packages/sdk/src/headless/backend.ts packages/sdk/src/namespaces/export.ts; red sdk-14882 packages/sdk pnpm exec vitest run src/headless/export-warnings.test.ts
git checkout -q $B -- apps/viewer/src/sdk/adapters/export-adapter-step.ts; red viewer-14882 apps/viewer env TEST_PATTERN=export-adapter-step.warnings pnpm run test
export IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only; T="cargo test -p ifc-lite-export --no-fail-fast"
# The head of bundle K2: the whole crate, and every line of the pinned exports that differs from its base on main.
K=2c191f8a23ff903b39852658fc59d3c05999dce2; KB=808ff141012b84cfc94da216e2912c84f130d6a3; has $K; has $KB; H0=$(git rev-parse HEAD)
node scripts/fixtures/fetch-fixtures.mjs --check > "$L/fx" 2>&1; echo "RESULT fixtures exit=$?"
git checkout -q --detach $K && echo "RESULT K2 HEAD $(git rev-parse HEAD)"
$T > "$L/k2" 2>&1; c=$?; echo "RESULT k2-rust exit=$c $(grep -a '^test result' "$L/k2" | awk '{p+=$4; f+=$6; i+=$8} END{print p" passed, "f" failed, "i" ignored"}')"
grep -aE '^test .* FAILED$|^error' "$L/k2" | sort -u | head -8 | cut -c1-120 | sed 's/^/RESULT k2-red: /'
grep -aE 'MOVED|has no pin|stale pin' "$L/k2" | sort -u | sed -E 's/pinned ([0-9a-f]+) \(([0-9]+) bytes\), got/was \2,/; s/^ */RESULT   /' | cut -c1-190
X=rust/export/tests/zz_dump.rs; cp "$J/dump.rs" $X; mkdir -p "$L/new" "$L/old"
DUMP_DIR="$L/new" $T --test zz_dump > "$L/d1" 2>&1; echo "RESULT dump-new exit=$?"
git checkout -q $KB -- rust/export/src; DUMP_DIR="$L/old" $T --test zz_dump > "$L/d2" 2>&1; echo "RESULT dump-old exit=$?"
rm -f $X; git reset -q --hard $H0 && [ "$(git rev-parse HEAD)" = "$H0" ] || { echo "RESULT could not go back"; exit 1; }
grep -aE '^error' -A6 "$L/d1" "$L/d2" | head -20
(cd "$L" && ls new | wc -l | sed 's/^ */RESULT   files compared: /'; for f in new/*; do n=${f#new/}; cmp -s "old/$n" "new/$n" || { echo "RESULT   diff == $n $(wc -c < "old/$n") to $(wc -c < "new/$n") bytes, $(diff "old/$n" "new/$n" | grep -c '^[<>]') lines"; diff -U0 "old/$n" "new/$n" | grep -aE '^[-+]' | grep -avE '^(---|\+\+\+) (old|new)/' | cut -c1-170 | sed 's/^/RESULT   diff /' | head -10; }; done)
green rust-both . $T --test issue_14817_whole_counts --test issue_14882_quantity_number --test step_log_parity
sed -i 's/^    schema == "IFC4X3"$/    schema == "NONE"/' rust/export/src/step_log/counts.rs; red rust-14817 . $T --test issue_14817_whole_counts
git checkout -q adf8579ac73a32b90cc8b912e5b5bde738c39105 -- rust/export/src; red rust-14817-reverted . $T --test issue_14817_whole_counts
sed -i 's/canon(merge_target.unwrap_or(&target))/canon(\&target)/' rust/export/src/step_log/write.rs; red rust-14817-merge . $T --test issue_14817_whole_counts
sed -i 's/matches!(target, "IFC2X3" | "IFC4") \&\&/matches!(target, "NONE") \&\&/' rust/export/src/schema_quantity_number.rs; red rust-14882 . $T --test issue_14882_quantity_number
sed -i 's/^\( *\)\.chain(retyped_numbers(&pass, &target))/\1/' rust/export/src/step_log/write.rs; red rust-14882-retyped . $T --test issue_14882_quantity_number
R=rust/export/src/step_log; git checkout -q $O -- $R/attrs.rs $R/counts.rs $R/created.rs $R/pass.rs $R/values.rs; red rust-14817-slot . $T --test issue_14817_whole_counts
echo "RESULT left over: $(git status --short -- $SRC | wc -l) changed files"
# PR 1 in its own checkout, with the engine of this one
W2=$(mktemp -d)/pr1; P1=4de5586e87f9b566934d23c13ab71f36f8f5d1d9; has $P1
git worktree add -q --detach "$W2" $P1 && cp -R packages/wasm/pkg/. "$W2/packages/wasm/pkg/" && cd "$W2" && echo "RESULT PR 1 HEAD $(git rev-parse HEAD)" || { echo "RESULT PR 1 checkout failed"; exit 1; }
CI=true pnpm install --frozen-lockfile > "$L/i" 2>&1 && pnpm exec turbo run build --filter=@ifc-lite/create --output-logs=errors-only > "$L/b" 2>&1 || { echo "RESULT PR 1 build failed"; tail -30 "$L/i"; tail -30 "$L/b"; exit 1; }
bash "$J/m8c.sh"
