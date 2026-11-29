# Your to-dos: one session, top to bottom

Everything an agent can't do, saved for the end in the order you'll do it. It's about 2–3 hours, plus
recording. Tick boxes as you go and paste the outputs marked **📋** back to the lead.

## Morning notes (2026-11-29)

- Start `shopify app dev` first and wait for it to be ready, then `npm run worker`. With the worker running, `shopify app dev` fails at `prisma migrate deploy` with "database is locked".

- Run `sudo pmset -a disablesleep 0` to let the Mac sleep again.
- The app secret was printed in the chat when `shopify app env pull` ran. It's a dev app; rotate it in the
  Dev Dashboard if you like, then run `shopify app env pull` again.
- Steps 3, 4 and the chaos half of 6 are done. Start at step 5.

## Before you start

- [ ] Shopify online assessment done (if it's still pending, do it first).
- [ ] Dev store created ✅ (done).

## 1. Machine setup (10 min)

> Done in the cloud session (2026-11-29): Shopify account, org, dev store `receipts-dev.myshopify.com`,
> CLI login, `shopify app config link` (committed). On your own computer you still need the clone,
> `npm install`, `npx prisma migrate deploy` and `shopify auth login`, because `shopify app dev`
> needs a tunnel the cloud container can't open. Skip `shopify app config link`: it's already linked.

```bash
node -v                                  # 22.12 or newer
npm install -g @shopify/cli@latest
shopify version                          # must be 3.92+ for Events

git clone https://github.com/Aliankhann/Receipts.git
cd receipts
npm install
npx prisma migrate deploy

npm run doctor                           # tells you what's missing, in order
shopify app config link                  # "Create a new app", name it Receipts
git add shopify.app.toml && git commit -m "Link app config"
```

## 2. Demo data (5 min)

- [x] ~~Admin → Products → Import → `test/fixtures/products.csv`~~ Done by the lead via `shopify store execute` (50 products, 66 variants in receipts-dev).
- [ ] Skim `docs/spec/acceptance.md` and delete anything you don't want or understand.

## 3. Run it and take the baseline (10 min) ✅ done by the lead 2026-11-29

```bash
shopify app dev        # terminal 1: pick your dev store, approve install, press p to open
npm run worker         # terminal 2
```
- [x] Note the app URL `shopify app dev` prints (it changes on every restart).
- [x] ~~Click **Start tracking** (was Take baseline)~~ Done from the CLI: run 1, checked 116 (50 products, 66 variants).

## 4. Spike edits: S3 (20 min) ✅ done by the lead via `shopify store execute`

Do these one at a time and watch terminal 2 for `delivery N → applied`:
- [x] Change a variant **price**
- [x] Change a **title**
- [x] Change a **status** (Active → Draft)
- [x] Edit **tags**
- [x] **Add a variant** to a product
- [x] **Create** a product, then **delete** one
- [x] One save that changes **title and price together** (expect two deliveries)

```bash
npm run spike:report                     # terminal 3: answers the open questions, writes docs/learn/spike-report.md
npm run fixtures:export                  # saves one real body per subscription
git add docs/learn/spike-report.md test/fixtures/events && git commit -m "Spike results" && git push
```
**📋 Nothing to paste.** Just push. The lead reads the report and fixtures from the branch, fills in
`docs/learn/findings.md`, and fixes the parser if the real body differs.

## 5. Click-through: S8 + S10 input (15 min)

- [ ] Changes page: each edit from step 4 appears with the right before/after and a **Live update** badge.
- [ ] Click a row → evidence page (What changed, How we know, Technical details).
- [ ] **Updates from Shopify** page: anything "Skipped (older)" or "Couldn't process", with a reason?
- [ ] "Open in admin" link and "Older changes" paging work.

**📋 Paste:** one ranked list of everything that looks wrong or ugly.

## 6. Gate A + B: failure suite (15 min): chaos ✅ 6/6 twice by the lead; quiz and demo are yours

```bash
shopify app env pull                     # writes .env (gitignored)
# stop the worker (Ctrl+C in terminal 2), then:
npm run chaos -- --url <app URL from step 3> --shop YOUR-STORE.myshopify.com
npm run chaos -- --url <app URL from step 3> --shop YOUR-STORE.myshopify.com
npm test
npm run worker                           # restart it
git add docs/qa/chaos-runs.md && git commit -m "Chaos against my store" && git push
```
**📋 Nothing to paste.** Chaos appends each run's table to `docs/qa/chaos-runs.md`. Just push.

- [ ] (Optional, for AC-6.9 "in admin") change one price by hand in admin and check the Changes page shows exactly one row.
- [ ] Gate quiz: ask the lead for the five questions. Explain the flow aloud once.
- [ ] Missed-delivery demo by hand: stop `shopify app dev` and the worker, edit a title in admin,
      start both again, click **Check store now**. The change should appear once with a **Store check** badge.

## 7. Recheck the drafts (20 min)

- [ ] `docs/DECISIONS.md` is drafted. Recheck it and put it in your own words (you'll be asked about it).
      The README has no "How AI was used" or "What surprised me" section (your call, 2026-11-29); surprises are in `docs/learn/findings.md`.

## 8. Release: S11 + S12 (1 h)

- [ ] Fresh install from the README only: new folder, follow "Run it" step by step. **📋 Paste** anything that didn't work.
- [ ] While recording, save two screenshots: `docs/images/changes.png` (Changes page) and `docs/images/evidence.png` (one change's evidence page). The README already links them.
- [ ] Rehearse `docs/demo-script.md` twice, record 2 minutes, and cut a 20–30 s GIF to `docs/demo.gif`.
- [ ] Read the full diff on GitHub (the repo is **public**), then approve: merge to `main` and push the `v0.1` tag.
