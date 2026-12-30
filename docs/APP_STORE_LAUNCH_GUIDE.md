# SceneLink — App Store launch guide (iOS, Capacitor)

This guide takes SceneLink from the repository to TestFlight and App Store review.
The project includes a native shell; it is **not yet App Store submission-ready**.
The remaining provider, signing, and physical-device gates are mandatory. A
successful Linux web test is not evidence of a signed iOS build.

## What is already in the repo

| Item | Where |
| --- | --- |
| Capacitor workspace (separate from the Render backend and the Netlify build) | `mobile/package.json`, `mobile/package-lock.json` |
| Capacitor config: `appId` `app.scenelink.www`, name `SceneLink`, dark `#0B0B0F` | `mobile/capacitor.config.json` |
| iOS Xcode project (Swift Package Manager, iOS 16+) | `mobile/ios/App/App.xcodeproj` |
| App icon + splash sources generated from the real SceneLink logo | `mobile/resources/` |
| Generated iOS icon and splash asset catalogs | `mobile/ios/App/App/Assets.xcassets/` |
| Native bridge (haptics, share sheet, safe areas, status bar, keyboard, geolocation, push, offline banner, deep links) | `web/frontend/js/sl-capacitor-bridge.js` (also bundled in `js/sl-bundle-7d.js`) |
| Universal Links file (Team ID placeholder `TEAMID`) | `web/frontend/well-known-public/apple-app-site-association` |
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

Apple requires an equivalent privacy-preserving login when an app uses a
third-party/social login for its primary account (guideline 4.8); the planned
solution is Sign in with Apple. **Keep Apple disabled until the provider and
secure token lifecycle have passed end-to-end validation.**

1. Identifiers → **+** → **Services IDs**. Description `SceneLink Web`, identifier
   for example `app.scenelink.web` (a Services ID, different from the bundle ID).
2. Enable **Sign in with Apple** → Configure:
   - Primary App ID: `app.scenelink.www`
   - Domains: `scenelink.app`
   - Return URLs: `https://scenelink.app/`
3. Use the actual verified Services ID for the website and the explicit native
   App ID for native authentication, group both under the same primary App ID,
   and allow only those exact audiences in the server verifier. The current
   website config uses the bundle-ID placeholder, and Apple is turned off.
4. P0 provider lifecycle: the current website only forwards the identity token,
   not the authorization code. Add authenticated state/nonce checks, code
   exchange with Apple's `/auth/token` endpoint, and verify the returned token
   subject and audience against the original verified identity before use.
   Keep revocable tokens encrypted server-side with narrow access and never log
   them. Revoke the associated grant with Apple's `/auth/revoke` on deletion;
   use a durable, bounded retry path if Apple's endpoint is unavailable. Do
   not block deletion if no revocable Apple token exists, or claim revocation
   succeeded when it did not. Keep the current explicit manual fallback for
   such legacy cases. Validate Apple provider-side credential changes too.
5. Add and test the native AuthenticationServices or a supported system
   authentication integration (including the actual signed Sign in with Apple
   capability). Google currently uses a web popup too; embedded webview sign-in
   can be blocked. Returning from a system auth flow must establish the app's
   own session safely, not require the person to copy or paste a token.
6. After those code and provider checks, configure the actual Services ID,
   native App ID, associated key, and allowed return URL through the secure
   provider/server setup. Never put the Apple private key in the repository or
   frontend, or paste it in chat. Publish only after the guarded release passes
   real first/return sign-in, private relay email, cancellation, session
   persistence, account deletion/revocation, and physical-device tests. Apple
   stays off otherwise; do not represent Google or Apple as validated native
   login before that gate.

Apple references: [Sign in with Apple REST API](https://developer.apple.com/documentation/signinwithapplerestapi/),
[TN3194: account deletion and token revocation](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple),
and [App Review guidelines](https://developer.apple.com/app-store/review/guidelines/).

## 4. Swap the Team ID for Universal Links

1. Use a signed development build or archive and read its exact
   `application-identifier` from the entitlements with
   `codesign -d --entitlements :- /path/to/App.app`. It should have the verified
   App ID prefix followed by `.app.scenelink.www`. The prefix is usually the
   Team ID but must not be guessed from one. From the repository root, run
   `node mobile/scripts/prepare-universal-links.cjs --preview <signed-application-identifier>`
   to print the proposed AASA; nothing is written or deployed by this command.
2. Review the output, replace the source file through the guarded release on
   the exact verified identifier, and run the same command with `--check` to
   validate all three AASA service identifiers. Do not publish the placeholder
   or overwrite an association for a different signing team.
3. After approved publication, check both entitled applinks hosts with no
   HTTP redirects: `https://scenelink.app/.well-known/apple-app-site-association`
   and `https://www.scenelink.app/.well-known/apple-app-site-association`.
   Each must respond 200/application/json with the exact signed identifier.
   If the www host is an intentional redirect, remove that entitlement and use
   the canonical host, rather than assuming an HTTP redirect is a valid AASA.
4. In the signed archive, inspect `com.apple.developer.associated-domains`
   and `application-identifier`. Test a shared venue, event, list and plan link
   from Messages/Notes on an actual device, including cold start and sign-in.
   See [Supporting associated domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains).

## 5. Build on a Mac

Requirements as of December 2026: a Mac or authorized macOS build host with
**Xcode 26 or newer and the iOS 26 or later SDK**, Node 24, and Swift Package
Manager (CocoaPods not required). The older Xcode 15.2 machine cannot upload
this App Store build. Apple's [current SDK requirement](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a/)
applies to uploads since April 28, 2026; iOS 27 SDK or later [is required starting April 2027](https://developer.apple.com/news/?id=k1mtkt1k).
This toolchain minimum is distinct from the iOS 16+ deployment target.

```bash
git clone <repo> && cd <repo>
git checkout <verified-release-commit>
cd mobile
npm ci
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
4. Confirm the capabilities **Associated Domains**, **Push Notifications** and,
   after implementing it, **Sign in with Apple**. The existing source's
   `aps-environment` says `development`; Xcode derives the signed value from
   the provisioning profile. Inspect the actual signed distribution archive
   for `aps-environment=production` before production push acceptance (do not
   assume a source plist proves what was signed).
5. Pick an iPhone simulator and press Run. Check: dark splash with the gold logo,
   the site loads, the status bar text is light, save/favorite taps give a light
   haptic (haptics only on a real device), and Share opens the iOS share sheet.

## 6. TestFlight

1. https://appstoreconnect.apple.com → **Apps** → **+** → New App.
   Platform iOS, name `SceneLink`, primary language English (U.S.), bundle ID
   `app.scenelink.www`, SKU `scenelink-ios`.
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

- **Name**: SceneLink. **Subtitle** (30 chars max), for example
  `Boston bars, food & events`.
- **Category**: Food & Drink (secondary: Social Networking or Lifestyle).
- **Description** and **Keywords**. Do not use "what's on" wording.
- **Support URL**: `https://scenelink.app/contact`.
- **Marketing URL** (optional): `https://scenelink.app/`.
- **Privacy Policy URL**: `https://scenelink.app/privacy`.
- **Screenshots**: 6.9"/6.7" iPhone (1320×2868 or 1290×2796) required; 6.5"
  optional if 6.7" is supplied. Take them on a simulator or device from the real
  app: Home, Explore, Map, Tonight, a venue page, Plan with friends, Social.
  iPad screenshots are needed because the target supports iPad
  (`TARGETED_DEVICE_FAMILY = 1,2`); alternatively set it to iPhone only in Xcode.
- **App icon**: 1024×1024, no alpha (already in the asset catalog).
- **Age rating**: complete the current questionnaire accurately for
  user-generated content, messaging, nightlife and alcohol references. Let App
  Store Connect compute the rating; do not preselect an unsupported rating.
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
- **Sign in with Apple**: complete the equivalent privacy login gate if Google
  sign-in is shown (section 3). The current production frontend explicitly
  disables Apple. Do not submit a native build with broken third-party login.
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
- Google and Apple sign-in inside the app, including first/return sign-in,
  Apple private relay email, cancel/error/retry, session continuity after
  system auth, and Apple access revocation on account deletion.
- Save / favorite / RSVP give haptic feedback.
- Share opens the iOS share sheet.
- Map / Explore "Use my location" asks for location permission once.
- Airplane mode shows the offline banner; turning the network back on shows
  "Back online".
- Open `https://scenelink.app/venues/<slug>` from Notes or Messages; it opens in
  the app after the Team ID swap.
- Keyboard shows the accessory bar; inputs are not hidden behind the keyboard.
- Delete account works (use approved isolated/reviewer test data, not Andrew's
  personal account): sessions and user data are removed; provider revocation
  is verified, and previously missing tokens have honest manual fallback.
- Report and block abusive UGC; verify moderation response, support contact,
  no reappearance after refresh, and all friend interactions with two users.
- Check usage reasons and SDK privacy manifests in the signed archive; App
  Privacy labels must match the actual current app and third-party practices.
  Verify native-only features in the real binary, not only an iPhone Safari
  session. A live website wrapper alone may not meet guideline 4.2.

## Android (later)

The workspace is Android-ready: `@capacitor/android` is installed. On a machine
with Android Studio run `cd mobile && npx cap add android && npx cap sync android`.
Before publishing on Google Play, set the package name in
`web/frontend/well-known-public/assetlinks.json` (currently
`app.scenelink.android`, while the Capacitor app ID is `app.scenelink.www`) and
replace the SHA-256 placeholder with the release signing certificate fingerprint.

