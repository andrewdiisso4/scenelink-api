# Local interactive interface preview

`qa/interaction-preview.mjs` serves the real API and `web/frontend` against a new in-memory PGlite database. It is a disposable interface review environment, separate from the hosted acceptance gate and all production databases.

## Managed preview setup

Use the managed `sites-preview` daemon only. Do not use the repository's existing `npm run dev`, which starts the ordinary API entrypoint.

Create a small **local wrapper** at `.openai/interactive-preview/package.json`:

```json
{
  "name": "scenelink-local-interactive-preview",
  "private": true,
  "scripts": {
    "dev": "node ../../qa/interaction-preview.mjs"
  }
}
```

Then point the daemon at that wrapper directory:

```sh
sites-preview start "$PWD/.openai/interactive-preview"
```

Run the command from this repository's root. Keep the local wrapper out of the release commit. Open the **exact URL returned by the CLI** in the cloud browser. Do not choose or rewrite its hostname or port. The harness accepts `PORT`, `--port`, `--strictPort`, and `--host` if supplied by the daemon; defaults are port 3000 and host 0.0.0.0. Only the daemon should start the HTTP listener.

Run `sites-preview status` for diagnostics and `sites-preview stop` before restarting. A restart discards all preview changes and reseeds the fixtures. The server reads frontend files directly; static edits only need a browser refresh. API code changes require a daemon restart.

## Fixture login and routes

Every page has a `TEST PREVIEW` banner linking to `/__preview/`. The guide lists the deliberately public, disposable login:

- Member: `qa.member@example.invalid`
- Collaborator: `qa.friend@example.invalid`
- Password for either fixture: `SceneLink-preview-only-2026!`

Use the normal application's login form. No real credential or hosted QA password is needed.

Review `/explore?view=list`, `/events`, `/nightlife?view=list`, `/tonight`, and `/my-lists`. The member has three saved venues, two owned private lists, one accepted shared list, an accepted fictional friend, and a private event RSVP. The local calendar has eight explicitly fictional events spread across today and later dates. There are nine active fictional venues and one inactive fictional venue. All preview data disappears at shutdown.

## Isolation and evidence boundaries

The harness always creates its own in-memory PGlite instance and overwrites any inherited `DATABASE_URL` with its owned loopback socket. It refuses `.env` files. It uses the actual schema initialization and the existing fixture seeder, plus migration 017 only in the new disposable database to exercise synthetic price provenance. The fixture price evidence and reviewed event flags are testing data, never factual review of real venues or events.

Outbound server HTTP, SMTP, model/provider calls, OAuth, Google ratings, photo uploads, imports and service-worker caching are disabled. Browser requests are same-origin only and external links are prevented from navigating. Third-party map tiles are unavailable; the real map fallback is expected. Real Google ratings and real booking destinations are not fabricated for this preview.

The server uses the application's genuine authentication, list, RSVP, planning and discovery paths. Preview success establishes local functional evidence only. It does not establish native PostgreSQL concurrency, hosted QA, production provider operation, mobile hardware acceptance or a production rollout.

## Offline startup check

This command initializes and verifies the disposable database, fixture counts and fixture password without starting an HTTP listener:

```sh
node qa/interaction-preview.mjs --check
```

Expected summary: 9 active venues, 8 events, 3 lists, 3 consumer users, providers/mail disabled, `httpListenerStarted:false`.
