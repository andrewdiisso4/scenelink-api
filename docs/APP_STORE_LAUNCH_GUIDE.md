# SceneLink — App Store launch guide (iOS, Capacitor)

This guide takes SceneLink from the repository to TestFlight and App Store review.
Everything that can be done on Linux is already done in `mobile/`. The remaining
steps need a Mac with Xcode and an Apple Developer account.

## What is already in the repo

| Item | Where |
| --- | --- |
| Capacitor workspace (separate from the Render backend and the Netlify build) | `mobile/package.json`, `mobile/package-lock.json` |
| Capacitor config: `appId` `app.scenelink.www`, name `SceneLink`, dark `#0B0B0F` | `mobile/capacitor.config.json` |
| iOS Xcode project (Swift Package Manager, iOS 16+) | `mobile/ios/App/App.xcodeproj` |
| App icon + splash sources generated from the real SceneLink logo | `mobile/resources/` |
| Generated iOS icon and splash asset catalogs | `mobile/ios/App/App/Assets.xcassets/` |
| Native bridge (haptics, share sheet, safe areas, status bar, keyboard, geolocation, push, offline banner, deep links) | `web/frontend/js/sl-capacitor-bridge.js` (also bundled in `js/sl-bundle-7d.js`) |
| Universal Links file (Team ID from `SL_APPLE_TEAM_ID` at publish; otherwise `TEAMID`) | `web/frontend/well-known-public/apple-app-site-association.template` |
| Android App Links file (fingerprint placeholder) | `web/frontend/well-known-public/assetlinks.json` |

The `mobile/` folder has its own `package.json`, so `npm install` at the repo root
(Render) and the Netlify build (`web/frontend`) never install Capacitor.

### How the app loads content

`mobile/capacitor.config.json` sets `server.url` to `https://scenelink.app`, with
`iosScheme: https`, `hostname: scenelink.app` and `errorPath: offline.html`.

This is deliberate:

- The site calls its API with same-origin `/api/...` paths, which Netlify proxies to
  Render. Render's CORS only allows `https://scenelink.app`.
- Venue pages (`/venues/<slug>`), event pages (`/events/<key>`) and shared lists
  (`/lists/<id>`) are rendered by the backend, not stored as static files.

A purely bundled copy served from another origin would break API calls (CORS) and
those pages. Loading `https://scenelink.app` keeps sign-in, sessions and every page
identical to the website, and every Netlify publish updates the app automatically.
The bundled `webDir` copy is still shipped inside the app and is used for the
offline fallback page.

Because the bridge ships with the website, the native features turn on in the app
only after the bridge changes are published on Netlify (with Andrew's approval).

## 1. Apple Developer enrollment

1. Go to https://developer.apple.com/programs/enroll/.
2. Choose one:
   - **Individual**: fastest. The App Store seller name is Andrew's personal name.
     No D-U-N-S number needed.
   - **Organization**: seller name is the company (for example the SceneLink LLC).
     Needs a registered legal entity, a free D-U-N-S number
     (https://developer.apple.com/enroll/duns-lookup/), a work email on the company
     domain, and a public website. Apple may call to verify.
3. Pay the US $99/year membership and wait for approval (usually 24–48 hours,
   longer for organizations).
4. After approval, open https://developer.apple.com/account and note the
   **Team ID** (Membership details, 10 characters).

## 2. Register the App ID

1. Certificates, Identifiers & Profiles → Identifiers → **+** → App IDs → App.
2. Bundle ID: **Explicit** `app.scenelink.www` (must match `appId` and the
   Universal Links file).
3. Enable capabilities: **Associated Domains**, **Push Notifications**, and
   **Sign in with Apple**.
4. Register.

## 3. Turn on Sign in with Apple

Apple requires Sign in with Apple (or an equivalent privacy login) when an app
offers Google Sign-In (guideline 4.8).

1. Identifiers → **+** → **Services IDs**. Description `SceneLink Web`, identifier
   for example `app.scenelink.web` (a Services ID, different from the bundle ID).
2. Enable **Sign in with Apple** → Configure:
   - Primary App ID: `app.scenelink.www`
   - Domains: `scenelink.app`
   - Return URLs: `https://scenelink.app/`
3. The website reads the Apple button from `window.__SL_ENV`, written at
   Netlify build time. Do not hard-code the bundle id as the client id.
   On Netlify set:
   - `SL_APPLE_CLIENT_ID` = the Services ID (for example `app.scenelink.web`)
   - `SL_APPLE_ENABLED` = `true`
   `web/frontend/js/config.js` and the copy inside `js/sl-bundle-7d.js` stay
   off until both are set. `config.js` is served with `must-revalidate`.
4. Render → `scenelink-api-prod` → Environment: set `APPLE_CLIENT_ID` to the same
   Services ID. Redeploy the API.
5. Publish the site (Netlify build runs `scripts/generate-env.js`).
6. Check: the sign-in sheet shows **Continue with Apple**, and signing in works on
   iPhone Safari and inside the app.

## 4. Swap the Team ID for Universal Links

1. On Netlify set `SL_APPLE_TEAM_ID` to the 10-character Team ID (for example
   `AB12CD34EF`). The next publish stamps
   `web/frontend/well-known-public/apple-app-site-association` from
   `apple-app-site-association.template`. Until that variable is set, the public
   file keeps the `TEAMID` placeholder and is harmless.
2. Publish on Netlify.
3. Check: `curl -s https://scenelink.app/.well-known/apple-app-site-association`
   returns JSON (`content-type: application/json`) and the body shows
   `AB12CD34EF.app.scenelink.www`, not `TEAMID`.
4. The app already has the Associated Domains entitlement
   (`applinks:scenelink.app`, `applinks:www.scenelink.app`,
   `webcredentials:scenelink.app`) in `mobile/ios/App/App/App.entitlements`.

## 5. Build on a Mac

Requirements: macOS with Xcode 16 or newer, Node 24, and CocoaPods is **not**
needed (the project uses Swift Package Manager).

```bash
git clone <repo> && cd <repo>
git checkout feat/ios-capacitor-appstore
cd mobile
npm install
npx cap sync ios
npx cap open ios
```

To regenerate icons and splash screens after changing `resources/`:

```bash
python3 scripts-generate-assets.py
npm run assets
```

In Xcode:

1. Select the **App** project → target **App** → **Signing & Capabilities**.
2. Check **Automatically manage signing** and pick the SceneLink team.
3. Confirm the bundle identifier is `app.scenelink.www`.
4. Confirm the capabilities **Associated Domains** and **Push Notifications**
   appear (they come from `App.entitlements`; if Xcode shows a warning, click
   **+ Capability** and add them).
5. Pick an iPhone simulator and press Run. Check: dark splash with the gold logo,
   the site loads, the status bar text is light, save/favorite taps give a light
   haptic (haptics only on a real device), and Share opens the iOS share sheet.

## 6. TestFlight

1. https://appstoreconnect.apple.com → **Apps** → **+** → New App.
   Platform iOS, name **SceneLink Tonight**, primary language English (U.S.),
   bundle ID `app.scenelink.www`, SKU `scenelink-ios`.
   The name under the icon stays **SceneLink**. The store name is
   **SceneLink Tonight** so it is not the unrelated app already called
   SceneLink, and so it still fits when the product leaves Boston.
   Paste-ready fields are in `mobile/APP_STORE_CONNECT.md`.
2. In Xcode, choose **Any iOS Device (arm64)** as the destination.
3. **Product → Archive**. When the Organizer opens, choose **Distribute App →
   App Store Connect → Upload**. Keep automatic signing.
4. Wait for the build to finish processing (email from Apple, often 10–30 min).
5. App Store Connect → SceneLink → **TestFlight**. Answer the export compliance
   question if asked (the app uses only standard HTTPS;
   `ITSAppUsesNonExemptEncryption` is already `false`).
6. Add internal testers, install TestFlight on the iPhone, and test the flows in
   the checklist below.

## 7. App Store Connect metadata checklist

- **Name**: SceneLink Tonight (the icon still says SceneLink). **Subtitle**
  (30 chars max): `Plan nights out in your city`.
  Do not put a city in the name. Boston is the first city inside one app;
  later cities are more listings, not a new binary or a new brand.
  An unrelated app already uses the exact name SceneLink
  (apps.apple.com/us/app/scenelink/id6758458590, site scenelink.fun).
- **Category**: Food & Drink (secondary: Lifestyle).
- **Description** and **Keywords**. Do not use "what's on" wording.
  Full paste-ready copy is in `mobile/APP_STORE_CONNECT.md`.
- **Support URL**: `https://scenelink.app/contact`.
- **Marketing URL** (optional): `https://scenelink.app/`.
- **Privacy Policy URL**: `https://scenelink.app/privacy`.
- **Screenshots**: 6.7" iPhone (1290×2796) required. The Xcode target is
  iPhone only (`TARGETED_DEVICE_FAMILY = 1`), so iPad screenshots are not
  required. Take them on a simulator from the real app: Home, Explore, Map,
  Tonight, a venue page, Plan with friends.
- **App icon**: 1024×1024, no alpha (already in the asset catalog).
- **Age rating**: answer the questionnaire. User-generated content (posts,
  reviews, messages) and nightlife/alcohol references usually lead to 17+ /
  18+. Moderation tools exist: report content and block users.
- **App Privacy (Nutrition Labels)**: declare what the app collects, linked to
  the user: contact info (name, email), user content (posts, reviews, messages,
  lists, plans), identifiers (account ID), usage data (analytics), and precise or
  coarse location only if the user taps Near me / Use my location. Purchases: none
  in the app today. Tracking: none.
- **Demo account for App Review**: create a dedicated reviewer account on
  production only with Andrew's approval (it is production data), with a verified
  email, and put its email and password in App Review Information. Add notes on
  where to find account deletion.
- **In-app account deletion** (guideline 5.1.1(v)): already built. Path: Profile →
  Settings → **Delete my account**, type DELETE to confirm. Mention this path in
  the review notes.
- **Sign in with Apple**: must be live before submission if Google sign-in is
  shown (section 3).
- **Guideline 4.2 (minimum functionality)**: the app adds native haptics, the
  native share sheet, native location permission, push notifications, offline
  handling, Universal Links and a native splash/status bar. In review notes, list
  these native features.
- **Push notifications** (optional for launch): create an APNs key in
  Certificates, Identifiers & Profiles → Keys, then set `APNS_KEY_ID`,
  `APNS_TEAM_ID`, `APNS_BUNDLE_ID=app.scenelink.www`, `APNS_KEY_P8` on Render.
  The app registers tokens with `POST /api/push/register-token` after permission
  is granted. The bridge does not prompt at launch; call
  `window.SceneLinkNative.enablePush()` from a user action (for example a
  notifications setting).

## 8. Test checklist on a real iPhone (TestFlight)

- Cold start shows the dark splash, then Home.
- Sign up, verify email, sign in, stay signed in after opening a venue.
- Google sign-in inside the app (Google sometimes blocks sign-in in embedded
  browsers; if it fails, note it and plan a native sign-in plugin).
- Save / favorite / RSVP give haptic feedback.
- Share opens the iOS share sheet.
- Map / Explore "Use my location" asks for location permission once.
- Airplane mode shows the offline banner; turning the network back on shows
  "Back online".
- Open `https://scenelink.app/venues/<slug>` from Notes or Messages; it opens in
  the app after the Team ID swap.
- Keyboard shows the accessory bar; inputs are not hidden behind the keyboard.
- Delete account works (use a test account created for this, not Andrew's).

## Android (later)

The workspace is Android-ready: `@capacitor/android` is installed. On a machine
with Android Studio run `cd mobile && npx cap add android && npx cap sync android`.
Before publishing on Google Play, set the package name in
`web/frontend/well-known-public/assetlinks.json` (currently
`app.scenelink.android`, while the Capacitor app ID is `app.scenelink.www`) and
replace the SHA-256 placeholder with the release signing certificate fingerprint.

