# HerNest

A household operating system for busy parents, with **Cleo**, an AI assistant
who knows the family's calendar, bills, tasks, school, meals and wellness, and
can act on them (with permission).

Web app on Vercel, wrapped as a native iOS app with Capacitor for TestFlight.

## What's in the app

The tab bar has five tabs:

| Tab | What it holds |
| --- | --- |
| **Today** | Morning briefing, what's on today, nudges, birthdays, upcoming trips |
| **Plan** | Calendar, Tasks, School and Meals |
| **Cleo** | Chat with Cleo: answers, plans, adds events and tasks, finds places |
| **Bills** | Bills, due dates and spending |
| **Me** | Wellness (Thrive check-in) and Style, plus About you, Your family, Connections, Notifications & account, and What Cleo knows |

Connections: Google Calendar, Outlook Calendar, Apple / iPhone calendars,
Gmail (school, appointment and receipt mail), Oura and Apple Health. Bank
accounts (Plaid) are coming soon.

## Stack

- React 19, TypeScript and Vite, with Zustand for state and Dexie for local cache
- Firebase Auth and Firestore (rules in `firestore.rules`)
- Vercel serverless functions in `api/` (Node), plus Vercel crons
- Capacitor 8 for iOS (`ios/`, app id `com.hernest.app`)
- Anthropic Claude for Cleo, via `/api/claude`
- Apple Maps Server API for place search and travel times
- Sentry for errors, PostHog for product analytics (both optional)

## Getting started

```bash
npm install
cp .env.example .env.local   # then fill in the values (see the comments in the file)
npm run dev
```

The client needs the `VITE_FIREBASE_*` values. Everything else in
`.env.example` is server-only and lives in Vercel's environment variables:
never commit real values, and never commit the Apple Maps `.p8` key.

### Design preview (no sign-in)

```bash
npx vite --config vite.preview.config.ts --port 5199
```

Open `/preview.html?tab=home` (or `plan`, `cleo`, `budget`, `me`,
`connections`, ...). Firebase, wearables and AI are swapped for a made-up
household (`src/dev/preview`). Add `&theme=dark` or `&theme=light` to pin the
appearance, `&plan=week|school|meals` for a Plan segment, and
`&screen=login` for the sign-in screen.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm test` | All unit tests (Vitest), app and `api/` |
| `npm run test:rules` | Firestore rules tests against the emulator |
| `npm run lint` | ESLint |
| `npm run build` | Type-check and production build to `dist/` |
| `npm run ios:sync` | Build, then copy `dist/` into the iOS project |
| `npm run ios:open` | Open the iOS project in Xcode |
| `npm run ai:cost` | Daily AI cost report (needs the `FIREBASE_*` server values) |

## Layout

```
src/
  core/            data, sync and business logic (firebase, connectors, bills, ...)
    cleo/          Cleo's agent: prompt, pipeline, tool registry, runs, evals
      tools/       tools Cleo can call (calendar, tasks, places)
  modules/         one folder per screen (home, plan, cleo, bills, me, connections, ...)
  shared/          components, theme helpers, appearance
  dev/preview/     fakes for the design preview
api/               Vercel functions (claude, connectors, cron, push, household, ...)
  _lib/            shared server code and its tests
ios/               Capacitor iOS project
docs/              design notes, Cleo eval reports
```

## Cleo

Cleo's tools live in a registry (`src/core/cleo/tools`). Each tool has a rung:
**auto** (safe, runs straight away, such as adding to HerNest's own
calendar), **propose** (shows a card the person approves, such as adding to
Google or iPhone calendars) or **confirm**. Every run is logged to
`cleo_runs`. Where Cleo adds events is a per-person choice in Connections
("Cleo adds events to").

Text from outside the household, such as place names from the map provider,
is treated as untrusted and cleaned in `api/_lib/placeText.js` before Cleo or
a calendar event sees it.

**Evals:** `src/core/cleo/evals` holds the case set and fixtures. The live
eval is skipped in a normal `npm test`. To score real model replies:

```bash
CLEO_LIVE_EVAL=1 npx vitest run src/core/cleo/evals/live.eval.test.ts
```

This needs a working `ANTHROPIC_API_KEY` in `.env.local` and costs API
credits. `CLEO_EVAL_CASES` and `CLEO_EVAL_CONFIGS` narrow the run. Reports go
to `docs/cleo-evals/`.

## Notifications and crons

`vercel.json` runs `/api/cron` once in every UTC hour (24 daily crons; the
Hobby plan allows 100). The 06:00 UTC run is the full one (calendar refresh,
Gmail scan); the others only send morning briefings. A briefing goes out only
between 7 and 10am in the person's own time zone, once per local day. People
with no time zone on record fall back to `DEFAULT_TIME_ZONE`
(America/Chicago). `api/_lib/cronSchedule.test.js` guards this.

**Function limit:** the Hobby plan allows 12 functions, and going over fails
the deploy silently. Each file directly in `api/` is one function
(`api/_lib` doesn't count). Add actions to an existing function rather than
new files; `api/_lib/functionCount.test.js` fails the test suite first.

## Release flow

`dev` → `staging` → `main`. `main` is production (Vercel deploys on push).
Work lands on `dev`; promotions are `--no-ff` merges ("promote: dev into
staging", "promote: staging into main").

For iOS, see [TESTFLIGHT.md](TESTFLIGHT.md): run `npm run ios:sync`, then
archive in Xcode. Before each tester round, run through
[QA_CHECKLIST.md](QA_CHECKLIST.md) on a real phone.
