# STEP 09.6 — Production Commission Activation Readiness Checklist & Go-Live Runbook

> **Phase:** PHASE 09 — Teacher Commission, Earnings & Ledger System (`STEP 09.0` – `STEP 09.6`)  
> **Date:** 2026-11-21 (`Asia/Ho_Chi_Minh`)  
> **Current Production Financial Activation Status:** **`HOLD — AWAITING OWNER ACTIVATION CHECKLIST SIGN-OFF`**  
> **Observed Local Dev `tmdemy` Snapshot (Read-Only, Untouched During STEP 09.6):** `20` deployed migrations up to date; `BEFORE === AFTER` (`1` policy, `3` activation windows with `1` active enabled window, `1` earning, `1` ledger entry, `45` orders, `10` payment transactions — pre-existing prior to STEP 09.6 execution and left 100% untouched). Production databases MUST start with Commission **DISABLED** (`0` earnings) until all 4 blockers below are signed off.

---

## 1. Mandatory Pre-Activation Blockers (Must Be Cleared Before `enabled: true`)

Real financial recognition MUST remain **DISABLED** until the project owner explicitly signs off on every blocker below:

### Blocker 1 — Owner Policy Sign-Off on Durable Retry Timestamp Semantics (`S1` / `S2` / `S4`)
- **Verified Actual Behavior (Reproduced in STEP 09.3 Group I `S1`–`S4`):**
  - **Already Committed Recognition (Class C):** Immutable forever; policy replacement or deactivation never alters committed `TeacherEarning` or `TeacherLedgerEntry` rows.
  - **In-Process `SERIALIZABLE` Retry (Class A):** Discards rolled-back attempt and captures fresh `clock_timestamp()` within milliseconds. Notifications roll back atomically inside `tx`.
  - **Durable Worker Retry Across Separate Processing Attempts (Class B):**
    - `S1` (Deactivation between failed attempt and retry): If attempt 1 fails during an enabled window (e.g., missing policy) and Admin disables Commission before retry, attempt 2 settles at retry-time `clock_timestamp()` as `FEATURE_DISABLED` (`0` earning).
    - `S2` (Policy swap between failed attempt and retry): If attempt 1 fails under `v1 (70/30)` and Admin swaps to `v2 (80/20)` before retry, attempt 2 commits under `v2 (80/20)`.
    - `S4` (Order expiration before durable retry): If attempt 1 fails before `order.expiresAt` and retry executes after `order.expiresAt`, payment routes to `PENDING_MANUAL_REVIEW (ORDER_EXPIRED)` (money preserved in `PaymentTransaction`; requires Admin review).
- **Required Owner Decision:**
  - [ ] **Option A (Accept Current Semantics):** Commit-time `clock_timestamp()` remains the authoritative settlement timestamp; operational runbook requires Admin never to deactivate Commission while failed `PaymentWebhookEvent` retries are in flight, and to resolve `ORDER_EXPIRED` manual reviews via existing Admin payment workflows.
  - [ ] **Option B (Anchor to Webhook Receipt / Provider Transfer Time):** Approve a targeted follow-up task before activation to anchor durable retry eligibility/policy windows to `PaymentWebhookEvent.receivedAt` or authenticated provider transfer timestamp.

### Blocker 2 — Verified PostgreSQL Database Backup & Restore Drill
- **Current Status:** Pre-activation backup of `tmdemy` / production PostgreSQL has **NOT been independently verified**.
- **Required Owner Actions:**
  - [ ] Execute `pg_dump --format=custom --no-owner --file=tmdemy_pre_commission_activation.dump <DATABASE_URL>`
  - [ ] Verify dump integrity via `pg_restore --list tmdemy_pre_commission_activation.dump` and confirm restore into a temporary scratch DB succeeds.
  - [ ] Confirm `0` incompatible fractional-VND pending SePay orders exist (also enforced automatically by `setCommissionActivationStateService` preflight).

### Blocker 3 — Live External SePay Sandbox / Staging Webhook Acceptance
- **Current Status:** All automated tests used authenticated isolated SePay webhook payloads (`Apikey`). **Live external SePay bank/webhook delivery remains NOT VERIFIED.**
- **Required Owner Actions:**
  - [ ] Configure staging SePay webhook URL + `SEPAY_API_KEY` + bank account env vars.
  - [ ] Execute a live low-value staging bank transfer (e.g., `2,000 VND` or `10,000 VND`) against staging with Commission enabled.
  - [ ] Confirm `Order = COMPLETED`, `Enrollment = ACTIVE`, `PaymentTransaction = SUCCESS`, `TeacherEarning` & `EARNING_RECOGNIZED` ledger entry created atomically, and visible in Teacher Earnings UI & Admin Earnings UI.

### Blocker 4 — Controlled Production Go-Live Runbook (STEP 09.4 APIs / STEP 09.5 Admin UI)

Once Blockers 1–3 are signed off, execute in strict order:

1. **Verify Baseline State (Read-Only):**
   - `npx prisma migrate status` -> confirm all `20` migrations applied (`Database schema is up to date!`).
   - `GET /api/admin/commissions/policies` -> verify current policies (`activePolicy: null` on fresh DB).
   - `GET /api/admin/commissions/activation` -> confirm `currentState.enabled === false`.
2. **Create & Activate Initial Commission Policy (v1):**
   - Via Admin UI (`/admin/commissions`) or `POST /api/admin/commissions/policies`:
     ```json
     {
       "name": "TMdemy Standard Commission v1",
       "teacherRateBps": 7000,
       "platformRateBps": 3000,
       "holdingPeriodDays": 7,
       "expectedCurrentVersion": 0,
       "notes": "Owner-approved initial MVP policy"
     }
     ```
   - Verify `201 Created` (`policy.version === 1`). *(Commission is still DISABLED at this point — zero earnings recognized yet.)*
3. **Verify Worker Configuration & Health:**
   - Confirm `.env` worker settings (`COMMISSION_RELEASE_WORKER_ENABLED=true`, `COMMISSION_RELEASE_POLL_INTERVAL_MS=60000`, `COMMISSION_RELEASE_BATCH_SIZE=50`, `COMMISSION_RELEASE_CONCURRENCY=2`, `COMMISSION_RELEASE_FAILURE_COOLDOWN_MS=300000`, `COMMISSION_RELEASE_OVERDUE_THRESHOLD_MS=300000`).
4. **Activate Commission Recognition (Go-Live Toggle):**
   - Via Admin UI (`/admin/commissions`) or `POST /api/admin/commissions/activation`:
     ```json
     {
       "enabled": true,
       "reason": "Owner-authorized PHASE 09 production go-live"
     }
     ```
   - Verify `200 OK` (`enabled: true`, `effectiveFrom` recorded).
   - *(Note: Historical completed orders prior to `effectiveFrom` are NEVER backfilled.)*
5. **Post-Activation Continuous Verification:**
   - Run `GET /api/admin/earnings/reconciliation?limit=200` immediately after first live order and daily thereafter -> verify `status === "CONSISTENT"`, `automaticRepair: false`, `discrepancyCount === 0`, `totalAbsoluteDiscrepancyVnd === "0"`, `netSignedDiscrepancyVnd === "0"`.
   - Monitor structured logs (`component: "commission"`) for `commission_configuration_error`, `commission_ledger_integrity_failed`, `overdue_earning_detected`, or `wallet_integrity_discrepancy`.

---

## 2. Emergency Rollback / Pause Procedure

If an operational anomaly occurs after activation:
1. Pause new commission recognition safely via `POST /api/admin/commissions/activation` with `{ "enabled": false, "reason": "Emergency operational pause: <ticket>" }`.
2. Confirm existing SePay payments continue completing normally without commission recognition.
3. Confirm already-recognized `PENDING` earnings remain intact and continue maturing/releasing via the Release Worker (never deleted, never mutated).
4. Inspect anomalies via `GET /api/admin/earnings/reconciliation` and structured logs (`PaymentWebhookEvent.lastError`).
5. **Never** run `prisma migrate reset`, `TRUNCATE`, or direct SQL deletions on `teacher_earnings` or `teacher_ledger_entries`.

---

## 3. Sign-Off Record

| Role | Blocker / Gate | Status | Sign-Off |
|---|---|---|---|
| **Backend & Financial Engineering** | STEP 09.0 – STEP 09.6 Engineering & E2E Acceptance | **PASS** | Automated Verification Complete |
| **Frontend Engineering** | STEP 09.5 UI, Typecheck, Tests & Production Build | **PASS** | Automated Verification Complete |
| **Project Owner** | Blocker 1: Durable Retry Policy Decision (`S1`/`S2`/`S4`) | **PENDING** | ______________________ |
| **Project Owner / Ops** | Blocker 2: Verified PostgreSQL Backup & Restore | **PENDING** | ______________________ |
| **Project Owner / QA** | Blocker 3: Live External SePay Staging Test | **PENDING** | ______________________ |
| **Project Owner** | Blocker 4: Go-Live Authorization (`enabled: true`) | **PENDING** | ______________________ |
