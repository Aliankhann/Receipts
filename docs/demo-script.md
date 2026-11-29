# 2-minute demo script

Before recording:

1. Run `shopify app dev` in terminal 1. Wait until it is ready.
2. Run `npm run worker` in terminal 2. Start it only after step 1 is ready. Starting the worker first gives "database is locked".
3. Start tracking if it is not started yet. The Changes page button should say **Check store now**.
4. Open "Trail Water Bottle" in another admin tab.

Use fake product names only. Terminal font at 18pt.

| Time | Merchant clicks and sees | Say |
| --- | --- | --- |
| 0:00 | Open Receipts from the store admin. The **Changes** page shows the **At a glance** strip and the **Changes** table. | "Change logs are only useful if you can trust them. Shopify can send an update twice, out of order, or not at all. This one shows its evidence." |
| 0:15 | In the other admin tab, open "Trail Water Bottle", change the **500 ml** variant price, click **Save**. Back in Receipts, reload **Changes**. The new row shows **Price changed**, the variant name **500 ml** under the product, Before, After, **Noticed**, and **Source: Live update**. | "Here's the row: before, after, and the source says Live update. It came from Shopify's live update." |
| 0:35 | Click the product name in that row. The page title reads **Price changed: Trail Water Bottle · 500 ml**. Show **What changed** and **How we know**. Click **Technical details** to open it. | "What changed, how we know, and the technical details: delivery id, attempts, and the exact payload Shopify sent." |
| 0:50 | Terminal: stop the worker. Run `npm run chaos -- --url <app URL>`. It uses a throwaway chaos shop, so the Changes page is not affected. Wait for the **6/6 passed** table. Start the worker again. | "This suite causes each failure on purpose: repeats, 20 parallel copies, out-of-order updates, a forged signature, a crash mid-transaction, a missed update. Six of six." |
| 1:15 | Stop the app and the worker. In admin, change the title of "Enamel Camp Mug". Start the app, wait until it is ready, then start the worker. In Receipts, click **Check store now**. A message reads **Store checked: found 1 change we'd missed**. The new row shows **Source: Store check**. Click it. **How we know** says "Found during a store check at…". Click **Check store now** again. The message reads **Store checked: nothing missed**. | "The app was down for that edit. The store check reads the store, finds the change, and logs it once, marked Store check. Run it again: still once." |
| 1:45 | Open the README on screen, at **Known limits**. | "One honest limit: Shopify's live update reads the product when it sends, so fast edits like 10, 12, 15 may show only 10 to 15. Next I'd add a scheduled store check and a delete sweep." |
