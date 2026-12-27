export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=a66a172916693bb50f542ed48ffb5c3c826d4895
export REDCMDS='cargo test -p ifc-lite-export --test issue_14918_quantity_in_deleted_set --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" s3-14918 a6c91511316eaadd7fc18d539bbae38020d76f05 rust ifc-lite-export
