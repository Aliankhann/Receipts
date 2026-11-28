# 2-minute demo script

Before recording: app and worker running, baseline taken, chaos run once so the health strip isn't all zeros,
one product open in another admin tab. Terminal font at 18pt.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | Changes page | "Change logs are only useful if you can trust them. Shopify can send a delivery twice, out of order, or not at all. This one shows its evidence." |
| 0:15 | Admin tab: change a price, save. Back to the app, refresh | "Here's the row: before, after, and the badge says it came from an Events delivery." |
| 0:35 | Click the row → evidence page | "Delivery id, which subscription, attempts, how many duplicates we dropped, and the exact payload Shopify sent." |
| 0:50 | Terminal: stop worker, `npm run chaos -- --url … --shop …` | "This suite causes each failure on purpose: duplicates, 20 parallel copies, out-of-order, a forged signature, a crash mid-transaction, a missed delivery. Six of six." Back in the app, the health strip has moved. |
| 1:15 | Stop app and worker. Edit a title in admin. Start both, click **Run reconcile** | "The app was down for that edit. Reconcile reads the store, finds it, and it appears once, marked Reconcile. Run it again: still once." |
| 1:45 | README, Known limits | "One honest limit: Events reports state when it delivers, so fast edits like 10, 12, 15 may show only 10 to 15. Next I'd add a scheduled reconcile and a delete sweep, and compare Events against classic webhooks." |
