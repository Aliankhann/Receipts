# Your to-dos

Only things an agent can't do. Work top to bottom. Tick them off here, and the lead moves the matching
step in `docs/STATUS.md`.

## Now (S0, S1)

- [ ] If the Shopify online assessment is still pending, take it first.
- [ ] Create a Shopify Partner/developer account and a free **development store**.
- [ ] On your machine: Node 22.12+, git, `npm install -g @shopify/cli@latest` (`shopify version` must be **3.92+** for Events), `shopify auth login`.
- [ ] Clone this repo, `npm install`, then `npx prisma migrate deploy`.
- [ ] `shopify app config link`: create a new app. This fills `client_id` in `shopify.app.toml`.
      Commit that change. The client id isn't a secret, but **never commit `.env`**.
- [ ] Check the repo's visibility on GitHub. The plan says public. Read the diff before you make it public.

## S2

- [ ] Skim `docs/spec/acceptance.md` and delete anything you don't want or understand.
- [ ] Admin → Products → Import → `test/fixtures/products.csv` (50 fake products).

## S3 spike (about 30 minutes)

Three terminals:
```bash
shopify app dev          # approve the install prompt; note the "Local: http://localhost:PORT" URL
npm run worker
# third terminal for commands below
```
- [ ] Open the app in your store and click **Take baseline**. The banner should go away.
- [ ] In admin: edit a **price**, a **title**, a **status**, **tags**, **add a variant**, **create** and **delete** a product.
- [ ] After each edit, watch the app's terminal for the delivery and the worker's `delivery N → applied`.
- [ ] `npm run fixtures:export`, then search the fixtures for your store name. You should find nothing.
- [ ] `npx prisma studio`: in `Session`, check that `refreshToken` and `expires` are set (expiring offline tokens).
- [ ] Fill the answers into `docs/learn/findings.md`, or paste the terminal output to the lead and let them fill it in.

## Gate A

- [ ] A real price edit gives one row in the app with the right before and after.
- [ ] `shopify app env pull` (writes `.env` for chaos; it's gitignored).
- [ ] Stop the worker, then `npm run chaos -- --url http://localhost:PORT --shop YOUR-STORE.myshopify.com`.
- [ ] Run `npm test` yourself. Ask the lead for the five-question quiz.

## Gate B / C

- [ ] Write `docs/DECISIONS.md` in your own words (template inside).
- [ ] Click through the app and send one ranked list of what bothers you (S10).
- [ ] Do the store install from a fresh clone, following only the README (S11).
- [ ] Write "How AI was used" and "What surprised me" in the README. Record the 2-minute demo (`docs/demo-script.md`), cut `docs/demo.gif`.
- [ ] Approve the `v0.1` tag push.
