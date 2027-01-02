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
SceneLink Tonight is a hospitality app. Boston is the first city; the binary is not Boston-only. Bundle id app.scenelink.www. The icon label is SceneLink. The website, share titles, and home-screen name stay SceneLink.

Sign in with the demo account below (email is verified). Google sign-in is also offered. Sign in with Apple stays hidden until the Services ID is configured, so review will not see a broken Apple button.

Native features beyond a website wrapper:
- Haptics: saving a place gives a light tap on iPhone.
- Share sheet: Share on a venue, event, or list opens the iOS share sheet.
- Location: the map location button asks for When In Use permission and does not track in the background.
- Push: notifications register only after the member opts in. They are not requested at launch.
- Offline: losing the network shows an offline banner and the last loaded screen stays usable.
- Universal Links: https://scenelink.app links open the app once the Team ID is in the association file.

Account deletion: sign in, open Profile, then Settings, then Delete my account, and type DELETE. Deletion removes the account and the member’s posts, lists, and messages.

The app loads https://scenelink.app so the member session matches the website. Demo account:
Email: REPLACE_WITH_REVIEWER_EMAIL
Password: REPLACE_WITH_REVIEWER_PASSWORD
```

Create that account on production before you submit. Do not use a personal account.

## Reviewer test account

Andrew creates this after approving it. Do not create it from a deploy script.

1. Sign up at https://scenelink.app/signup with a dedicated mailbox Andrew controls, not a personal inbox.
2. Open the verification email and confirm the address. An unverified account cannot post, RSVP, plan, or message.
3. Sign in once and confirm Home, a saved place, and Profile → Settings → Delete my account are reachable. Do not delete the reviewer account.
4. Put that email and password only in App Store Connect review notes.

## Values Andrew must supply

| Value | Where it goes |
| --- | --- |
| 10-character Apple Team ID | Netlify `SL_APPLE_TEAM_ID`. The publish step writes it into `/.well-known/apple-app-site-association`. |
| Services ID for Sign in with Apple, for example `app.scenelink.web` | Netlify `SL_APPLE_CLIENT_ID`, and the same value as Render `APPLE_CLIENT_ID`. |
| Sign in with Apple enabled | Netlify `SL_APPLE_ENABLED=true`, only after the Services ID and return URL `https://scenelink.app/` exist. |
| Apple return URL | Apple Services ID configuration: domain `scenelink.app`, return URL `https://scenelink.app/`. |
| APNs key ID | Render `APNS_KEY_ID`. |
| APNs Team ID | Render `APNS_TEAM_ID` (same 10-character Team ID). |
| APNs bundle id | Render `APNS_BUNDLE_ID=app.scenelink.www`. |
| APNs private key (.p8 contents) | Render `APNS_KEY_P8`. |
| App Store listing name | App Store Connect name field: SceneLink Tonight. Do not change the icon name. |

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
