#!/usr/bin/env bash
# User provides standard libpq settings for a local, empty fictional DB.
set -euo pipefail
umask 077
dir="$(cd -- "$(dirname -- "$0")" && pwd)"
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
export LC_ALL=C
psql -XqAt -v ON_ERROR_STOP=1 -v with_legacy_end_date=false -F '|' -f "$dir/launch-database-integrity.fixture.sql" > "$temp/observed"
cat > "$temp/expected" <<'ROWS'
accounts|active_accounts|inventory|3
accounts|active_verified_email|readiness|1
accounts|active_without_verified_email|readiness|2
accounts|duplicate_normalized_email_groups|integrity|1
accounts|duplicate_normalized_username_groups|integrity|1
accounts|orphan_favorites|integrity|1
accounts|orphan_reviews|integrity|1
businesses|active_accounts|inventory|3
businesses|active_accounts_without_location|review|1
businesses|active_assignments_to_nonpublic_location|review|1
businesses|conflicting_primary_location_owners|review|1
businesses|orphan_location_assignments|integrity|1
events|current_reviewed_catalog_candidates|inventory|2
events|current_reviewed_without_venue_link|review|1
events|orphan_rsvps|integrity|1
events|past_rows_with_active_flag|inventory|2
venues|orphan_source_provenance|integrity|1
venues|public_catalog_rows|inventory|3
venues|public_exact_name_address_collision_groups|review|1
venues|public_manual_review_flag|review|1
venues|public_real_photo_flag|inventory|1
venues|public_with_missing_or_invalid_coordinates|review|2
venues|public_without_street_address|review|1
venues|total_rows|inventory|5
ROWS
diff -u <(sort "$temp/expected") <(sort "$temp/observed")
psql -XqAt -v ON_ERROR_STOP=1 -v with_legacy_end_date=true -F '|' -f "$dir/launch-database-integrity.fixture.sql" > "$temp/observed-legacy"
sed 's/events|past_rows_with_active_flag|inventory|2/events|past_rows_with_active_flag|inventory|1/' "$temp/expected" > "$temp/expected-legacy"
diff -u <(sort "$temp/expected-legacy") <(sort "$temp/observed-legacy")
psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" > "$temp/remaining-tables"
printf '0\n' > "$temp/empty-schema"
diff -u "$temp/empty-schema" "$temp/remaining-tables"
echo "48 SceneLink database integrity checks passed: 24 canonical-schema and 24 legacy-schema metrics."
echo "Fixture rollback confirmed: no public tables remain."
