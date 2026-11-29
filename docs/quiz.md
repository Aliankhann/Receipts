# Gate quizzes

Answer aloud without notes, then check against the files linked. If you can't answer one, ask Dev to
simplify that code or drop it from your claims.

## Gate A (core pipeline)
1. A delivery arrives twice with the same `shopify-webhook-id`. Which line of code stops the second one from writing a change? → `app/services/inbox.service.server.ts` + `app/repositories/delivery.repository.server.ts` (unique key → DuplicateKeyError)
2. Two *different* deliveries for the same price arrive out of order. Why doesn't dedupe help, and what does? → `docs/learn/S5.md`
3. Why does the request handler return 200 before diffing anything? → processing rule 3, `docs/learn/S6.md`
4. The worker throws after writing change rows. What's in the database afterwards? → chaos scenario 5
5. Why can a variant price delivery never hide a title change? → processing rule 6

## Gate B (proof)
1. Reconcile and Events both see the same edit. Why is there only one change row? → `docs/learn/S7.md`
2. What does reconcile still miss, and why? → deleted products, intermediate values
3. Why does the checkpoint only move when every page succeeds? What would break otherwise?
4. Is this exactly-once delivery? (No. Say what is once, and what makes it once.)
5. What breaks first at 100× traffic, and what would you change? → SQLite's single writer; Postgres + SKIP LOCKED
