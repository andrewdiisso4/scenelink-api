# Team logins and the developer API

## Permission matrix

| Action | Owner | Manager | Staff |
| --- | --- | --- | --- |
| Read listing, photos, events, promotions, reviews, analytics | Yes | Yes | Yes |
| Edit listing and photos | Yes | Yes | No |
| Create or edit promotions | Yes | Yes | No |
| Create or cancel events | Yes | Yes | Yes |
| Reply to reviews | Yes | Yes | Yes |
| Invite teammates, change roles, remove people | Yes | No | No |
| Billing and promoted checkout | Yes | No | No |
| Add venues or transfer a claim | Yes | No | No |

The last owner of a venue cannot be removed or demoted. Removed members lose access on the next request. Team changes are written to `venue_team_audit`.

Invited people accept `/business/invite?token=…` after signing in with a normal SceneLink account. The invite expires after 7 days and can be used once. The signed-in email must match the invite.

## What Andrew must configure

- SMTP (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL`) so invite emails send. If mail is not configured, the owner still receives a one-time accept URL in the dashboard response.
- `APP_BASE_URL=https://scenelink.app` so invite links use the public site.
- No extra paid place-provider keys are required. The public API reads SceneLink’s own catalog only.

## Public API

`GET /api/v1/public/venues`, `/venues/:id`, `/events`, `/events/:id`, `/areas`, `/categories`.

Send `X-Api-Key`. Keys are created at `/developers`. Only a hash is stored.
