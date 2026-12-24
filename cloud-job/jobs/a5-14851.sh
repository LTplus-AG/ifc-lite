# 14851: the change's own tests once, then each deliberate break. Runs in the repo root on Linux, packages are built.
T() { ( cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=2 --test-reporter=tap "$@" ) > "$TMPDIR/t.log" 2>&1; local rc=$?; echo "exit=$rc $(grep -E '^# (tests|pass|fail|skipped) ' "$TMPDIR/t.log" | tr '\n' ' ')"; grep -E '^ *not ok |error: ' "$TMPDIR/t.log" | cut -c1-220 | head -${N:-8}; }
V=apps/viewer/src
S=src/lib/storage/stored-models.test.ts U=src/hooks/ingest/storedModelUse.test.ts P=src/components/viewer/settings/StoredModelsSection.test.tsx
C=src/components/viewer/ViewportLoadErrorCard.test.tsx H=src/hooks/useIfcLoader.cacheHitTelemetry.test.tsx E=src/services/ifc-cache.test.ts
G=src/components/extensions/customization-flows.regression.test.tsx D=src/lib/unbounded/opfs-folder-cleanup.test.ts
for f in $S $U $P $C $H $E $G $D; do echo "RESULT own $f $(N=40 T $f)"; done
# breaks: each must be red
M() { local n=$1 f=$2 e=$3; shift 3; sed -i "$e" $V/$f; git diff --quiet && echo "MUT $n NOT APPLIED"; echo "MUT $n: $(N=5 T "$@")"; git checkout -q HEAD -- $V; }
M ignore-locks lib/storage/in-use-lock.ts 's/(lock ? whenUnused(locks, others, work) : null)/whenUnused(locks, others, work)/' $S
M old-entries services/ifc-cache-clear.ts 's/if (!isLockKnown(row.key, row.createdAt))/if (false)/' $S
M evict-open services/ifc-cache-quota.ts 's/ && !held?.has(storedModelLock(entry.key))//' $E
M no-hold hooks/ingest/wasmModelLoad.ts 's/= holdStoredModel(.*;/= Promise.resolve(true);/' $H
M no-ask components/viewer/settings/StoredModelsSection.tsx 's/if (!await confirmDialog(/if (!confirmDialog(/' $P
M no-link hooks/ingest/loadFailureReport.ts '/STORAGE_FULL.has/d' $C
M tab-hidden components/viewer/settings/SettingsDialog.tsx "/id === 'api-keys') return/a if (id === 'privacy') return isFeatureEnabled('privacy.analytics') || isFeatureEnabled('automate.extensions');" $C $G
echo "RESULT clean $(git status --short | wc -l)"
