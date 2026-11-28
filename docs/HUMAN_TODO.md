# Your to-dos: one session, top to bottom

Everything an agent can't do, saved for the end in the order you'll do it. It's about 2–3 hours, plus
recording. Tick boxes as you go and paste the outputs marked **📋** back to the lead.

## Before you start

- [ ] Shopify online assessment done (if it's still pending, do it first).
- [ ] Dev store created ✅ (done).

## 1. Machine setup (10 min)

```bash
node -v                                  # 22.12 or newer
npm install -g @shopify/cli@latest
shopify version                          # must be 3.92+ for Events

git clone https://github.com/aliankhann/receipts.git
cd receipts
git checkout claude/ecstatic-allen-482ef8
npm install
npx prisma migrate deploy

shopify app config link                  # "Create a new app", name it Receipts
git add shopify.app.toml && git commit -m "Link app config"
```

## 2. Demo data (5 min)

- [ ] Admin → Products → Import → `test/fixtures/products.csv` (50 fake products).
- [ ] Skim `docs/spec/acceptance.md` and delete anything you don't want or understand.

## 3. Run it and take the baseline (10 min)

```bash
shopify app dev        # terminal 1: pick your dev store, approve install, press p to open
npm run worker         # terminal 2
```
- [ ] Note the app URL `shopify app dev` prints (you need it in step 6).
- [ ] In the app, click **Take baseline**. A toast reads "Baseline taken: N items stored".

## 4. Spike edits: S3 (20 min)

Do these one at a time and watch terminal 2 for `delivery N → applied`:
- [ ] Change a variant **price**
- [ ] Change a **title**
- [ ] Change a **status** (Active → Draft)
- [ ] Edit **tags**
- [ ] **Add a variant** to a product
- [ ] **Create** a product, then **delete** one
- [ ] One save that changes **title and price together** (expect two deliveries)

```bash
npm run fixtures:export                  # terminal 3
grep -ri "YOUR-STORE-NAME" test/fixtures # must print nothing
npx prisma studio                        # Session table: refreshToken and expires are set?
```
**📋 Paste:** terminal 2's worker lines, the fixtures:export output, and whether the Session has a refreshToken.
The lead fills in `docs/learn/findings.md` and fixes the parser if the real body differs.

## 5. Click-through: S8 + S10 input (15 min)

- [ ] Changes page: each edit from step 4 appears with the right before/after and an **Events** badge.
- [ ] Click a row → evidence page (delivery id, fields_changed, payload).
- [ ] **Deliveries** page: anything stale or failed, with a reason?
- [ ] "Open in admin" link and "Older changes" paging work.

**📋 Paste:** one ranked list of everything that looks wrong or ugly.

## 6. Gate A + B: failure suite (15 min)

```bash
shopify app env pull                     # writes .env (gitignored)
# stop the worker (Ctrl+C in terminal 2), then:
npm run chaos -- --url <app URL from step 3> --shop YOUR-STORE.myshopify.com
npm run chaos -- --url <app URL from step 3> --shop YOUR-STORE.myshopify.com
npm test
npm run worker                           # restart it
```
**📋 Paste:** both chaos tables.

- [ ] Gate quiz: ask the lead for the five questions. Explain the flow aloud once.
- [ ] Missed-delivery demo by hand: stop `shopify app dev` and the worker, edit a title in admin,
      start both again, click **Run reconcile**. The change should appear once with a **Reconcile** badge.

## 7. Your words (30–45 min)

- [ ] `docs/DECISIONS.md`: write the 8 decisions in your own words (prompts are inside).
- [ ] README → **How AI was used** and **What surprised me** (one bug the process caught: QA found two, see `docs/qa/S5-S8.md`).

## 8. Release: S11 + S12 (1 h)

- [ ] Fresh install from the README only: new folder, follow "Run it" step by step. **📋 Paste** anything that didn't work.
- [ ] Rehearse `docs/demo-script.md` twice, record 2 minutes, and cut a 20–30 s GIF to `docs/demo.gif`.
- [ ] Read the full diff on GitHub (the repo is **public**), then approve: merge to `main` and push the `v0.1` tag.
