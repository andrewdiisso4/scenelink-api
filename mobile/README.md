# SceneLink mobile (Capacitor)

Native iOS shell for https://scenelink.app. Android can be added later.

```bash
cd mobile
npm install
npx cap sync ios
npx cap open ios      # macOS + Xcode only
```

- Config: `capacitor.config.json` (`appId` `app.scenelink.www`, loads
  `https://scenelink.app`, offline fallback `offline.html`).
- Assets: `resources/icon.png` (1024×1024 RGB, no alpha), `resources/splash.png`,
  `resources/splash-dark.png` (2732×2732). Rebuild with
  `python3 scripts-generate-assets.py && npm run assets`.
- Full submission steps: `docs/APP_STORE_LAUNCH_GUIDE.md`.

This folder is not used by the Render or Netlify builds.
