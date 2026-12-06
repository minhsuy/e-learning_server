# STEP 09.3 — Performance & Query Plan Benchmark Report (10,000-Earning Fixture)

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Benchmark Script:** [test_step09_3_perf_benchmark.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_3_perf_benchmark.ts)  
> **Raw Evidence Log:** [STEP_09_3_perf_benchmark_10k.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_3_perf_benchmark_10k.log)

---

## 1. Environment & Isolated Fixture Specifications

- **Database Engine:** `PostgreSQL 16.11, compiled by Visual C++ build 1944, 64-bit` (local isolated ephemeral database `tmdemy_step093_perf_b4bd7cc0968b`, dropped on exit; `tmdemy` untouched).
- **Dataset Size:**
  - Teachers: **`50`**
  - Completed SePay Orders & `PaymentTransaction`s: **`10,000`**
  - `TeacherEarning` rows: **`10,000`** (`5,000` already released `AVAILABLE`, `500` due `PENDING`, `4,500` non-due `PENDING`)
  - `TeacherLedgerEntry` rows: **`15,000`** before sweep (`15,050` after 50-row batch release sweep)
  - `ANALYZE` executed on `teacher_earnings` and `teacher_ledger_entries` before capturing `EXPLAIN (ANALYZE, BUFFERS)`.

---

## 2. Actual `EXPLAIN (ANALYZE, BUFFERS)` Query Plans

### 2.1 Single-Teacher Wallet Ledger Aggregation (`300` Ledger Rows for 1 of 50 Teachers)
```text
Aggregate  (cost=369.34..369.37 rows=1 width=136) (actual time=1.071..1.071 rows=1 loops=1)
  Buffers: shared hit=304
  ->  Bitmap Heap Scan on teacher_ledger_entries  (cost=18.61..365.58 rows=300 width=14) (actual time=0.085..0.977 rows=300 loops=1)
        Recheck Cond: (teacher_id = 'db692b35-6ff7-4cb9-bc82-a23ebeb2b213'::uuid)
        Heap Blocks: exact=300
        Buffers: shared hit=304
        ->  Bitmap Index Scan on teacher_ledger_entries_teacher_id_created_at_id_idx  (cost=0.00..18.54 rows=300 width=0) (actual time=0.057..0.057 rows=300 loops=1)
              Index Cond: (teacher_id = 'db692b35-6ff7-4cb9-bc82-a23ebeb2b213'::uuid)
              Buffers: shared hit=4
Planning Time: 4.288 ms
Execution Time: 1.119 ms
```
**Index Used:** `teacher_ledger_entries_teacher_id_created_at_id_idx` (existing Migration #18 index).

### 2.2 Platform-Wide Ledger Liability Aggregation (`15,000` Ledger Rows)
```text
Aggregate  (cost=676.51..676.54 rows=1 width=136) (actual time=4.460..4.461 rows=1 loops=1)
  Buffers: shared hit=339
  ->  Seq Scan on teacher_ledger_entries  (cost=0.00..489.00 rows=15000 width=14) (actual time=0.017..1.461 rows=15000 loops=1)
        Buffers: shared hit=339
Planning Time: 0.178 ms
Execution Time: 4.506 ms
```
Single sequential aggregation pass (zero per-Teacher N+1 queries).

### 2.3 Due Pending Earning Candidate Lookup (`LIMIT 50` out of `10,000` Earnings)
```text
Limit  (cost=0.69..22.44 rows=50 width=40) (actual time=0.613..0.633 rows=50 loops=1)
  Buffers: shared hit=229
  ->  Incremental Sort  (cost=0.69..1199.59 rows=2755 width=40) (actual time=0.612..0.629 rows=50 loops=1)
        Sort Key: available_at, ((id)::text)
        Presorted Key: available_at
        Full-sort Groups: 2  Sort Method: quicksort  Average Memory: 27kB  Peak Memory: 27kB
        Buffers: shared hit=229
        ->  Index Scan using teacher_earnings_status_available_at_id_idx on teacher_earnings  (cost=0.29..1075.61 rows=2755 width=40) (actual time=0.533..0.567 rows=51 loops=1)
              Index Cond: ((status = 'pending'::teacher_earning_statuses) AND (available_at <= '2026-11-20 14:55:28.834'::timestamp without time zone))
              Filter: (teacher_amount > '0'::numeric)
              Buffers: shared hit=220
Planning Time: 0.201 ms
Execution Time: 0.656 ms
```
**Index Used:** `teacher_earnings_status_available_at_id_idx` (existing Migration #18 index); reads only `51` index entries to return `50` due candidates in **`0.656 ms`**!

---

## 3. Measured End-to-End Service Timings (Local PostgreSQL 16.11)

| Operation | Scope | Measured Timing | Notes |
|---|---|---:|---|
| Single-Teacher Wallet Service (`getTeacherWalletBalanceService`) | `300` ledger rows / `200` earnings (out of `10k`) | **`12.32 ms`** | Includes `RepeatableRead` `READ ONLY` tx + `clock_timestamp()` + ledger & earning cross-check |
| Platform Liabilities Service (`getPlatformTeacherLiabilitiesService`) | `15,000` ledger rows / `10,000` earnings | **`10.33 ms`** | Single SQL pass; verified `700,000,000 VND` exact conservation |
| Batch Release Sweep (`createCommissionReleaseWorker`, `batchSize=50`, `concurrency=4`) | `50` independent `SERIALIZABLE` release txs | **`181.97 ms`** | `50/50` released cleanly (~`3.64 ms`/earning amortized) |
| Full Read-Only Reconciliation (`runCommissionReconciliationService`) | `10,000` orders + `10,000` earnings + `15,050` ledger entries | **`4,143.76 ms`** | Chunked in `500`-row batches inside `RepeatableRead` `READ ONLY` tx (eliminated PG `54001` stack-depth overflow!) |

---

## 4. Scalability Findings, Real Bottleneck Fixed & Benchmark Limitations

- **Real Bottleneck Caught & Fixed During Benchmarking:** The initial unchunked Prisma `findMany({ take: 10000, select: { ..., ledgerEntries: true } })` generated a 10,000-element `IN (...)` parameter list that triggered PostgreSQL SQLSTATE `54001` (`stack depth limit exceeded` at default `max_stack_depth = 2048kB`). Adding internal `500`-row chunked pagination inside `findOrdersForReconciliation` and `findTeacherEarningsForReconciliation` eliminated the stack-depth error completely while preserving the single `RepeatableRead` snapshot.
- **No New Indexes or Materialized Wallet Cache Needed:** Existing Migration #18 indexes already deliver sub-2ms SQL wallet aggregation (`1.12 ms`) and sub-1ms due-candidate lookup (`0.66 ms`). Creating a materialized `TeacherWallet` table is neither justified nor permitted in STEP 09.3.
- **Benchmark Limitations (Honest Scope):**
  - Measured on a single local Windows PostgreSQL 16.11 workstation with warm shared buffers (`shared hit` = 100%, zero cold-disk I/O or network RTT).
  - Single-run measurements — not production multi-tenant load testing or p50/p95/p99 latency guarantees.
