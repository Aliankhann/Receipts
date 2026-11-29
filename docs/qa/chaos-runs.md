
## 2026-11-29T00:37:34.358Z · run mx140vg4 · simulated Admin API

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (simulated Admin API)

6/6 passed
```

## 2026-11-29T03:26:35.920Z · run mx1a28oz · simulated Admin API

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (simulated Admin API)

6/6 passed
```

## 2026-11-29T07:08:46.314Z · run mx1hzx0h · real store

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (real Admin API)

6/6 passed
```

## 2026-11-29T07:08:50.313Z · run mx1i0043 · real store

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (real Admin API)

6/6 passed
```
