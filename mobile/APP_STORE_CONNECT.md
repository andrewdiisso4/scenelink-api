# App Store Connect — paste this

One app for every city. Boston is the first city inside it, not the name of the app.
The icon and the in-app wordmark stay **SceneLink**. The store listing uses a
different name only because an unrelated app already occupies the exact title
“SceneLink” (App Store id 6758458590, scenelink.fun).

| Field | Value | Limit |
| --- | --- | --- |
| Name | SceneLink Tonight | 17 / 30 |
| Subtitle | Plan nights out in your city | 28 / 30 |
| Bundle ID | app.scenelink.www | |
| SKU | scenelink-ios | |
| Primary category | Food & Drink | |
| Secondary category | Lifestyle | |
| Price | Free | |
| Support URL | https://scenelink.app/contact | |
| Marketing URL | https://scenelink.app/ | |
| Privacy Policy URL | https://scenelink.app/privacy | |
| Copyright | 2027 SceneLink | |

## Keywords (94 / 100)

```
restaurants,bars,nightlife,events,plans,friends,map,tonight,food,drinks,neighborhoods,concierge
```

Do not put the app name or the word “Boston” in keywords. Boston would fight the
national name, and Apple already indexes the name.

## Promotional text (152 / 170)

```
Find a place, save it, and plan the night with friends. Boston is live. More cities are on the way. Ask the Concierge when you do not know where to start.
```

## Description

```
SceneLink is how you plan the night out.

Search restaurants, bars, nightlife and events. Save the places you want to try. Build a plan with friends, vote on the stops, and keep the night in one place.

Boston is the first city on SceneLink. The same app is how new cities show up: one account, one list of places, one plan.

What you can do
- Explore places by neighborhood, cuisine, vibe and what’s open
- See tonight’s events and spots that are open now
- Save lists and share them
- Plan a night with friends
- Ask the Concierge for a real place, not a generic tip
- Follow friends and see where they are headed

SceneLink does not book the table for you. Hours and tickets come from public listings and the venue, and you should confirm before you go.

Account deletion is in the app: Profile, then Settings, then Delete my account. Type DELETE to confirm.
```

## Review notes

```
SceneLink Tonight is a hospitality app. Boston is the first city; the binary is not Boston-only. Bundle id app.scenelink.www. The icon label is SceneLink.

Sign in with the demo account below (email is verified). Google sign-in is also offered. Sign in with Apple is offered when SL_APPLE_ENABLED is on.

Native behavior beyond the website: haptics on save, the iOS share sheet, When-In-Use location for the map, push registration after the member opts in, an offline banner, and Universal Links for scenelink.app.

Account deletion: sign in, open Profile, Settings, Delete my account, type DELETE.

The app loads https://scenelink.app so the member session matches the website. Demo account:
Email: REPLACE_WITH_REVIEWER_EMAIL
Password: REPLACE_WITH_REVIEWER_PASSWORD
```

Create that account on production before you submit. Do not use a personal account.

## Privacy nutrition (answers to match the policy)

Linked to the user, used for app functionality:

- Contact info: name, email
- User content: photos (if they add one), posts, reviews, messages, lists, plans
- Identifiers: user id
- Usage data: product interaction (first-party analytics)

Location: precise location, only when the member taps the map location control. Not used for tracking.

Tracking: no.

Purchases: none in the app.

## What still needs Apple’s site (cannot be done from the repo)

1. Apple Developer membership and the 10-character Team ID.
2. App ID `app.scenelink.www` with Associated Domains, Push, and Sign in with Apple.
3. Services ID (example `app.scenelink.web`) for the website button.
4. Netlify env: `SL_APPLE_TEAM_ID`, `SL_APPLE_CLIENT_ID`, `SL_APPLE_ENABLED=true`.
5. Render env: `APPLE_CLIENT_ID` set to that same Services ID, then redeploy the API.
6. A Mac: `cd mobile && npm install && npx cap sync ios`, then archive in Xcode and upload.

Until steps 4 and 5, the Apple button stays hidden on purpose. The association file
keeps the TEAMID placeholder until `SL_APPLE_TEAM_ID` is set.
