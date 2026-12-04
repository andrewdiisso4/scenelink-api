#!/bin/bash
# Intended for a trusted operator-owned scheduler, not a PR runner.
set -euo pipefail
umask 077
[[ $# -eq 6 ]] || { echo 'Usage: run_owned_venue_refresh.sh PINNED_PYTHON TRUSTED_CHECKOUT RELEASE PRIVATE_STATE BOUNDARY HASHED_IDENTITY_LEDGER' >&2; exit 2; }
python="$1"; repo="$2"; release="$3"; state="$4"; boundary="$5"; ledger="$6"
for path in "$python" "$repo" "$state" "$boundary" "$ledger"; do [[ "$path" = /* ]] || exit 2; done
[[ -d "$state" && ! -L "$state" && "$(stat -c '%u:%a' "$state")" = "$EUID:700" ]] || exit 2
[[ -f "$ledger" && ! -L "$ledger" && "$(stat -c '%u:%a' "$ledger")" = "$EUID:600" ]] || exit 2
exec 9<"$state"
flock -n 9 || { echo 'Refresh already running'; exit 0; }
previous=()
[[ ! -L "$state/last-state.json" ]] || exit 2
if [[ -f "$state/last-state.json" ]]; then previous=(--previous-state "$state/last-state.json"); fi
out="$state/run-$(date -u +%Y%m%dT%H%M%SZ)"
env -i HOME="$state" PATH=/usr/bin:/bin "$python" -I "$repo/qa/tools/scheduled_venue_refresh.py" \
  --release "$release" --boundary "$boundary" --known-identities "$ledger" "${previous[@]}" --out "$out"
stage="$(mktemp "$state/.promote.XXXXXXXX")"
trap 'rm -f -- "$stage"' EXIT
install -m 600 "$out/next-state.private.json" "$stage"
mv -fT -- "$stage" "$state/last-state.json"
