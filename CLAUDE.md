# The Arcade

- `npm test` builds the site, then runs every test; CI runs the same. One file without a build: `node --test tests/pass.test.ts`. Only `tests/site.test.mjs` reads `dist/`, so build before running it alone.
- After changing `src/pass/`, also run `npm run pass && node scripts/pass-check.ts`. It drives the pass in a real browser; CI runs it, `npm test` doesn't.
- CI runs on every pull request and on `main`; merge once it is green. It deploys nothing.
- Push first, then deploy: a deploy ships `origin/main`, not your checkout.
- Deploy with `npm run deploy`, never with `wrangler deploy` alone. It tests, builds, deploys, checks that the live site and `/pass.js` are that build, and puts the previous version back if they aren't. The games have the same `scripts/deploy.ts`: change it here, where its test is, and copy it over.
- `npm run shoot` expects the built site at http://localhost:4332 and doesn't start it.

## The pass is a public API

Every game loads `/pass.js` from the live site, so a deploy here reaches all of them within the hour, with no release on their side.

- Keep the `arcade:start` and `arcade:end` events, their fields, the mode names in `src/pass/economy.ts` and the cookie format working for games already deployed.
- Prices and payouts are tuned only in `src/pass/economy.ts`.
- The games' own browser checks read the built `public/pass.js` from this checkout.
- `src/pass/machines.gen.ts` is generated from `src/data/games.ts` by a regex that expects `slug`, `name`, `ground` and `bright` each on its own line with four spaces of indent.

## Adding or removing a game

`CONTRIBUTING.md` covers the catalogue entry, the machine and the game's side. It also takes:

- a case in `motif()` in `src/arcade/art.ts`. There is no default, so a missing one leaves the marquee without its picture and raises no error;
- `kindOf` in `src/arcade/scene.ts`, unless the machine is an upright;
- a cache rule in `public/_headers` and an entry in `scripts/capture.ts`;
- the number of games, which is written out in the README, several pages and the tests: search for the current number as a word;
- new pictures: `npm run build`, `npm run og`, `npm run hall` (needs a real GPU), then build again.

`og` and `hall` reuse an `astro preview` that is already running, even one from an older build. Run `npx astro preview stop` first.

No page may link to a game's repository; a test enforces it.
