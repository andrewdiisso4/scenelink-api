#!/usr/bin/env python3
"""Rebuild recovered named bundles and content-address execution references. Never deploys."""
from pathlib import Path
import re,json,hashlib
from datetime import datetime,timezone
import os
from sync_auth_css import sync_auth_css
epoch=os.environ.get('SOURCE_DATE_EPOCH')
built=(datetime.fromtimestamp(int(epoch),timezone.utc) if epoch is not None else datetime.now(timezone.utc)).isoformat()
root=Path(__file__).resolve().parent.parent/'frontend'
sync_auth_css(root)
tag='connected-20261207-launch-checks'
business_tag=tag+'-business-'+hashlib.sha256((root/'js/sl-business-app.js').read_bytes()).hexdigest()[:12]
business_access_tag=tag+'-business-access-'+hashlib.sha256((root/'js/sl-business-access.js').read_bytes()).hexdigest()[:12]
verification_tag=tag+'-verification-'+hashlib.sha256((root/'js/sl-verification-banner.js').read_bytes()).hexdigest()[:12]
email_verification_tag=tag+'-email-verification-'+hashlib.sha256((root/'js/sl-email-verification.js').read_bytes()).hexdigest()[:12]
password_reset_tag=tag+'-password-reset-'+hashlib.sha256((root/'js/sl-reset-password.js').read_bytes()).hexdigest()[:12]
for name in ['sl-bundle-7d.js','sl-bundle-7d-ui.js']:
 p=root/'js'/name;s=p.read_text();matches=list(re.finditer(r'/\* === (js/[^ ]+) === \*/',s));header=s[:matches[0].start()]
 p.write_text(header+'\n\n'.join('/* === '+m[1]+' === */\n'+(root/m[1]).read_text().strip() for m in matches)+'\n')
map_tag=tag+'-map-'+hashlib.sha256((root/'js/sl-perf-loader.js').read_bytes()).hexdigest()[:12]
# Every JS/CSS execution URL gets the release tag because exported originals have immutable caching.
pattern=re.compile(r'((?:/?(?:js|css)/)[A-Za-z0-9_./-]+\.(?:js|css))(?:\?v=[A-Za-z0-9_.-]+)?(?=[\x27\x22])')
for p in root.rglob('*'):
 if p.suffix not in ['.html','.js']:continue
 s=p.read_text();s=pattern.sub(lambda m:m[1]+'?v='+({'js/sl-business-app.js':business_tag,'js/sl-business-access.js':business_access_tag,'js/sl-perf-loader.js':map_tag,'js/sl-verification-banner.js':verification_tag,'js/sl-email-verification.js':email_verification_tag,'js/sl-reset-password.js':password_reset_tag}.get(m[1].lstrip('/'),tag)),s);p.write_text(s)
p=root/'sw.js';s=p.read_text();s=re.sub(r"const VERSION = '[^']+';", "const VERSION = 'sl-"+tag+"';",s)
for asset in ['ai-concierge-v5','sl-connected-api','sl-connected-actions','sl-connected-lists','sl-connected-plans','sl-venue-proof','sl-explore-assistant','sl-events','sl-social-profile','sl-social-messages']:
 path="  '/js/"+asset+".js?v="+tag+"',"
 if path not in s:s=s.replace('const SHELL_URLS = [','const SHELL_URLS = [\n'+path)
s=re.sub(r"phase: '[^']+'","phase: 'release-acceptance'",s);p.write_text(s)
p=root/'js/sl-version-marker.js';s=p.read_text()
for key,value in {'phase':'release-acceptance','sw_version':'sl-'+tag,'deploy':tag,'built':built,'backend_change':'paired-release-candidate'}.items():
 s=re.sub(key+r": '[^']+'",key+": '"+value+"'",s)
p.write_text(s)
# Preserve release provenance when issuing a new shared asset revision.
metadata=json.loads((root/'version.json').read_text())
metadata['verification_banner_cache_key']=verification_tag
metadata['business_access_cache_key']=business_access_tag
metadata['email_verification_controller_cache_key']=email_verification_tag
metadata['password_reset_controller_cache_key']=password_reset_tag
metadata.update({'phase':'release-acceptance','sw_version':'sl-'+tag,'timestamp':built,'status':'versioned_build','requires_paired_backend':True,'required_migration':'020_saved_itinerary_rooms.sql','rollout_order':'paired_backend_then_frontend','admin_controller_cache_key':tag,'business_controller_cache_key':business_tag,'map_loader_cache_key':map_tag,'summary':'Account and social release candidate: consistent sign-in and recovery, verified profile persistence, consent-aware people actions, recent-provider account deletion and branded welcome email. This build adds a confirmable footer newsletter and optional scoped signup email transport. Preserves unified discovery, high-contrast social links, the floating Concierge entry, and multi-location owner integrity with measured activity only. Adds current profile counts, confirmed profile/header identity synchronization, and narrow documented fixture exclusions including review writes and owner review reads. Includes canonical signed-in search, real profile and friend controls with copyable profile invites, reviewed event links and refreshed transactional email. Requires the paired API candidate. External provider cleanup and native App Store acceptance remain release gates; optional providers require their configured acceptance steps.'})
metadata['summary'] += ' Adds an explicit reviewed handoff from directory or Concierge itinerary options into a private group shortlist, with persisted-room readback and same-plan retry. Friends join only through the existing accepted-invitation flow.'
metadata['summary'] += ' Explore saves now require an account and confirmed server persistence; legacy simulated list pickers and success messages are retired.'
metadata['summary'] += ' Owners can copy a saved itinerary into a private group plan. Owner photo and promotion changes are rejected if the displayed location is stale.'
metadata['optional_media_migration']='022_durable_media_cleanup.sql'
metadata['media_uploads_enabled_by_default']=False
metadata['optional_apple_migration']='023_apple_authorization_lifecycle.sql'
metadata['apple_token_lifecycle_enabled_by_default']=False
metadata['summary'] += ' Adds default-off Apple authorization-code capture, encrypted revocation obligations and pending/manual deletion status. Requires explicit migration023, approved signing/encryption configuration, monitored worker operation and real-provider acceptance; Apple server notifications and native credential-state acceptance remain open.'
metadata['summary'] += ' Adds default-off durable media ownership and cleanup obligations, with honest pending/manual deletion status. Requires separate migration022, operational setup and real-provider acceptance before photo uploads are enabled.'
metadata['required_migration']='024_business_ownership_review.sql'
metadata['launch_acceptance_candidate_base']='b08638bce707ec726b472cb339c8840a411b5634'
metadata['summary'] += ' Adds an audited administrator ownership review with an exact location preview, recorded evidence and session revocation; real ownership must be verified before approval. Preserves full password-recovery links in plain-text email, rejects OAuth results after the starting account session changes, and supports fresh identity-checked photos for legacy stored image hints.'
metadata['google_place_ratings_enabled_by_default']=False
metadata['interactive_candidate_base']='6a1c8148a0d15300d10cf2fb7b4f011bccc0a896'
metadata['interactive_candidate_reconciled_source']='34409c6f925eadbe1f89f93712c854567edcfa59'
metadata['summary'] += ' Adds four-group catalog filtering, an explicit real-provider AI search entry with catalog-constrained results, an accessible reviewed-event calendar, Nightlife and Tonight private-planning paths, and an account-backed collection workspace. Google ratings are an on-demand, default-off provider capability with identity checks and a separate attributed display; reservation links remain external and never confirm bookings.'
metadata['summary'] += ' Preserves the parallel PR84 map keyboard targets, unsent zero-result Concierge draft, Boston date shortcuts, canonical venue links, Unicode collection search and Profile-owned friendship controls.'
metadata['social_account_candidate_base']='3562bc47576b02220414a639296d85e52b933f3c'
metadata['summary'] += ' Adds paginated incoming/sent friend requests and blocked-account management, account-owned retries and keyboard focus, confirmed message actions, session rejection clearing, and sign-out everywhere with a locked server authority check. Account deletion retains the current proof and provider-cleanup requirements. Real OAuth, mail, provider operation, hosted signed-in journeys and physical devices retain their separate acceptance gates.'
metadata['real_discovery_candidate_base']='8998384fc1ab465504528501c4ad8a86778f9a94'
metadata['venue_ai_search_enabled_by_default']=False
metadata['google_place_photos_require_configured_key']=True
metadata['summary'] += ' Replaces the simulated Explore helper with opt-in server-side OpenAI interpretation and catalog-constrained ranking. Directory map results are independently paginated and AI pins share the same ranked records. Adds canonical full venue pages, fresh attributed Google photos, reviewed venue events and confirmed RSVP readback, account-owned idempotent community reviews, and current-account review refresh. Restores Business login navigation, simplifies the footer, and uses a consistent open-only real AI search destination. Synthetic CI remains separate from live-provider and physical-device acceptance.'
(root/'version.json').write_text(json.dumps(metadata,indent=2)+'\n')
evidence=root.parent/'frontend-evidence';evidence.mkdir(exist_ok=True)
(evidence/'candidate-sha256.json').write_text(json.dumps({str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()},indent=2)+'\n')
print(tag)
