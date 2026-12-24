# #14635: ifc-history three times one after another, the touched tests, and the conformance tests with IfcOpenShell
. "$(dirname "$0")/l2-lib.sh"; M=4ac5bb01bda6775d398ff47dfcc04359cc479e68; git cat-file -e $M 2>/dev/null || git fetch -q origin $M
for i in 1 2 3; do part history-$i "node --test --test-reporter=tap tools/ifc-history/walk.test.mjs"; done
python3 -m venv $H/venv && $H/venv/bin/pip install -q -r tools/ifcopenshell_reference/requirements.lock > $H/pip.log 2>&1
echo "RESULT ifcopenshell exit=$? $($H/venv/bin/python -c 'import ifcopenshell;print(ifcopenshell.version)' 2>&1 | tail -1)"
export IFCOPENSHELL_PYTHON=$H/venv/bin/python
for p in export create parser; do f=$(touched $M HEAD $p); [ -z "$f" ] || part touched-$p "pnpm --filter @ifc-lite/$p exec vitest run $f" & done
part conformance-export "pnpm --filter @ifc-lite/export exec vitest run src/ifcopenshell-schema-conformance.test.ts" &
part conformance-create "pnpm --filter @ifc-lite/create exec vitest run src/ifcopenshell-ifc4x3-conformance.test.ts src/in-store/structural-create-gaps.test.ts" &
show; grep -ahiE 'skipped' $H/p/conformance-*.txt | sort -u | cut -c1-180 | sed 's/^/RESULT skip: /' | head -6
