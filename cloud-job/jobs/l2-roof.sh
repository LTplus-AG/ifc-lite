# #14672, units of copies: the tests of the copies with the fix, then with each place back to the unit's name alone. Each of those has to fail.
. "$(dirname "$0")/l2-lib.sh"; C=packages/create/src/in-store
T="src/in-store/roof-plane-quantities.e2e.test.ts src/in-store/copy-keeps-units.test.ts"
V="pnpm --filter @ifc-lite/create exec vitest run"
part 1-with-fix "$V $T"
without() { # name, file, what is there, what was there
  sed -i "s/$3/$4/" "$C/$2"; echo "RESULT $1 changed lines: $(git diff --numstat -- "$C" | cut -f1)"
  part "$1" "$V $T" red; git checkout -q HEAD -- "$C"
}
without 2-roof-property roof-plane-copy.ts 'units\.property(p)' 'p.unit'
without 3-clone-property edit/metadata-clone-effective.ts 'units\.property(property)' 'property.unit'
without 4-clone-quantity edit/metadata-clone-effective.ts 'unit: quantityUnits\[i\] ?? undefined' 'unit: quantity.unit'
show; echo "tracked changes: $(git status --short | wc -l)"
