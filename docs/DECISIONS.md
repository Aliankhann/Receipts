# Decisions

Write these yourself, in your own words. Agents don't edit this file. For each one: the choice, the
reason, and what you rejected. The lead's draft reasoning is in `docs/STATUS.md` under "Decisions made
by the lead". Check it, then decide whether you agree.

## Template

### <Decision>
- **Choice:**
- **Why:**
- **Rejected:**

## Prompts (one entry each)

1. Durable inbox + worker vs processing in the request
2. Dedupe on delivery id (`shopify-webhook-id`) vs event id
3. Version guard on `updatedAt`, and the tie rule
4. One subscription, one entity (variant payloads never touch product fields)
5. Reconcile through the same `applyState` as the worker
6. SQLite + one worker for v0.1
7. Our own HMAC check vs `authenticate.webhook`
8. Known gaps we accept: missed deletes, intermediate values, `payload_url`
