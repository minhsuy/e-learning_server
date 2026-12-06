# TMDEMY — AI Socratic Code Mentor Backend Implementation & Red-Team Report

**Date:** 2026-12-02  
**Repository:** `D:\e-learning-project\e-learning_server`  
**Status:** **COMPLETED & VERIFIED (`5/5` Red-Team E2E PASS | `8/8` Mentor P1 PASS | `10/10` Streak P1 PASS | `7/7` Streak P2 PASS | `28/28` REM-V2 PASS | `0` Prisma / TypeScript / ESLint errors)**

---

## 1. Executive Summary

The **AI Socratic Code Mentor** backend (`MENTOR-01` & `MENTOR-03`) has been built, hardened against adversarial prompt injection and sandbox side-channel exfiltration, and verified end-to-end in `e-learning_server` with **zero new npm dependencies** (reusing existing `@google/genai`, `zod`, `express`, and `@prisma/client`).

Key engineering guarantees delivered:
- **Decoupled On-Demand Architecture:** Served via `POST` and `GET /api/coding-exercises/:id/submissions/:submissionId/ai-mentor` with 1-1 PostgreSQL caching (`coding_mentor_feedbacks`), keeping `POST /submit` grading fast and isolated from upstream LLM latency/outages.
- **Two Structured Pedagogical Modes (Vietnamese):**
  - **`SOCRATIC_DEBUG`** (`WRONG_ANSWER`, `TIME_LIMIT_EXCEEDED`, `MEMORY_LIMIT_EXCEEDED`, `RUNTIME_ERROR`, `COMPILATION_ERROR`): root-cause diagnosis, 2–3 guiding Socratic questions, algorithm-level next-step hint, and current vs. target Big-O complexity — with **zero full solution code** and **zero hidden test leaks**.
  - **`CLEAN_CODE_REVIEW`** (`ACCEPTED`): objective Clean Code score (`1..10`), Time/Space Big-O estimate, strengths, refactoring suggestions, and **idempotent anti-farming Clean Code Bonus XP** (`+5` EASY / `+10` MEDIUM / `+15` HARD) awarded at most once per `(userId, exerciseId)`.
- **Layered Cost & Concurrency Protection (Zero Redis Required):**
  1. 1-1 DB cache per `submissionId` (`cached: true`, `$0` Gemini cost, zero quota deduction).
  2. In-flight singleflight deduplication (`Map<submissionId, Promise>`) collapsing concurrent duplicate `POST` calls into a single Gemini invocation.
  3. Per-`userId` sliding-window burst rate limiting (`6/min` POST, `30/min` GET).
  4. PostgreSQL-backed daily uncached quota (`AI_CODE_MENTOR_DAILY_LIMIT`, default `25/day` in `Asia/Ho_Chi_Minh`) with **zero dirty-cache writes** on upstream `503`/`429`/timeout/malformed JSON.

---

## 2. Database Schema & Additive Migration

- **Prisma Schema:** [schema.prisma](file:///D:/e-learning-project/e-learning_server/prisma/schema.prisma)
- **Applied Migration #27:** [migration.sql](file:///D:/e-learning-project/e-learning_server/prisma/migrations/20261202125000_add_coding_mentor_feedbacks/migration.sql) (`20261202125000_add_coding_mentor_feedbacks`)

| Schema Object | Physical Name | Key Fields & Constraints |
| :--- | :--- | :--- |
| `enum CodingMentorMode` | `coding_mentor_modes` | `SOCRATIC_DEBUG` (`socratic_debug`), `CLEAN_CODE_REVIEW` (`clean_code_review`) |
| `enum XPTransactionType` | `XPTransactionType` | Added `CODING_CLEAN_CODE_BONUS` (`coding_clean_code_bonus`) |
| `model CodingMentorFeedback` | `coding_mentor_feedbacks` | `submissionId` (`@unique`), `userId`, `exerciseId`, `mode`, `cleanCodeScore`, `isOptimalComplexity`, `timeComplexity`, `spaceComplexity`, `feedbackPayload` (`Json`), `bonusXpAwarded`, `modelId`, `promptVersion`, `latencyMs`; indexes `[userId, createdAt]`, `[exerciseId]` |

---

## 3. Security Hardening Inventory

| Control ID | Area | Hardening Applied | File(s) |
| :--- | :--- | :--- | :--- |
| **`MNT-01`** | Hidden Test `SyntaxError` Side-Channel | Separated parse-time syntax errors (`isCompilePhase: true`) from runtime exceptions (`isCompilePhase: false`). Runtime `throw new SyntaxError(...)` inside student functions classifies strictly as `RUNTIME_ERROR`; hidden test errors NEVER bubble into top-level `compilationError` or `CodingSubmission.errorMessage`. | [javascriptHarness.ts](file:///D:/e-learning-project/e-learning_server/src/integrations/e2b/javascriptHarness.ts), [codeExecution.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/codeExecution.service.ts) |
| **`MNT-02`** | Sandbox VM Lexical Isolation | Executed untrusted student `sourceCode` inside an isolated `node:vm` context (`vm.createContext` + `codeGeneration: { strings: false, wasm: false }`) blocking access to `process`, `require`, `eval`, `new Function`, `__TM_START_MARKER`, `__origStdoutWrite`, and `__testInputs`, while parsing inputs inside the VM realm for native `instanceof Array`. | [javascriptHarness.ts](file:///D:/e-learning-project/e-learning_server/src/integrations/e2b/javascriptHarness.ts) |
| **`MNT-03`** | Zero-Trust Prompting & Post-Generation Guardrails | (1) SQL projection omits `referenceSolution` entirely; (2) Hidden tests pass ONLY abstract metadata (`testNumber`, `status`, `executionTimeMs`, `timeLimitMs`); (3) Student code wrapped in `<student_code_untrusted>...</student_code_untrusted>` with closing-tag escaping; (4) `validateAndSanitizeMentorOutput()` redacts hidden test string, numeric (`>= 4` digits), compact JSON, and spaced JSON tokens; (5) Brace-balanced target function stripper + fenced code block stripper + multi-line `return ...;` stripper with context-aware Vietnamese Socratic fallbacks referencing `errorCategory` and `suspectedArea.construct`. | [codingMentor.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/codingMentor.repository.ts), [codingMentorPrompt.ts](file:///D:/e-learning-project/e-learning_server/src/services/codingMentorPrompt.ts) |
| **`MNT-04`** | Per-User Rate Limiter Keying | Fixed bucket key from `user?.id \|\| req.ip` to `user?.userId \|\| user?.id \|\| req.ip \|\| 'anonymous'` and added `aiMentorRateLimiter` (`6/min`) and `getAiMentorFeedbackRateLimiter` (`30/min`). | [codingExerciseRateLimit.middleware.ts](file:///D:/e-learning-project/e-learning_server/src/middlewares/codingExerciseRateLimit.middleware.ts) |
| **`MNT-05`** | Role & Ownership Matrix | Restricted hidden test un-redaction to `ADMIN` or `TEACHER` who is the actual `course.authorId`. Enforced submission ownership for `POST` generation while keeping `ADMIN` & Course Author read-only on `GET` / cached `POST`. | [codingSubmission.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/codingSubmission.service.ts), [codingMentor.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/codingMentor.service.ts) |
| **`MNT-08`** | Zero-`25P02` & Anti-Farming XP + Deadlock Hardening | Replaced `P2002` catch queries with `createXPTransactionIfNotExists()` (`ON CONFLICT DO NOTHING`) in `awardCodingExerciseCompletionXP` and `awardCodingCleanCodeBonusXP` (`coding-clean-code-bonus:{userId}:{exerciseId}`). Added `users(id) FOR UPDATE` lock acquisition in `awardLessonCompletionXP` before inserting child `xp_transactions` to prevent concurrent PostgreSQL `40P01` FK lock-upgrade deadlocks with `submitQuizService`. | [xp.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/xp.service.ts) |
| **`MNT-09` & `MNT-10`** | Config Standardization & Language Persistence | Standardized default Gemini model fallback to `'gemini-3.1-flash-lite'`, documented `GEMINI_*` & `AI_CODE_MENTOR_*` env vars in `.env.example`, and persisted actual `exercise.programmingLanguage`. | [gemini.config.ts](file:///D:/e-learning-project/e-learning_server/src/config/gemini.config.ts), [.env.example](file:///D:/e-learning-project/e-learning_server/.env.example), [codingSubmission.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/codingSubmission.service.ts) |

---

## 4. Clean Layered Architecture Inventory

```text
Router (src/routes/codingExercise.route.ts)
  -> Middleware (verifyAccessToken + UUID param validators + aiMentorRateLimiter)
    -> Controller (src/controller/codingMentor.controller.ts, Cache-Control: private, no-store)
      -> Services
           ├── src/services/codingMentor.service.ts  (Auth, 1-1 cache, singleflight, daily quota, Gemini call, Bonus XP)
           ├── src/services/codingMentorPrompt.ts    (Zero-Trust prompt builder & post-generation guardrail sanitizer)
           └── src/services/xp.service.ts            (Idempotent awardCodingCleanCodeBonusXP)
        -> Functional Repositories
             ├── src/repositories/codingMentor.repository.ts
             └── src/repositories/xp.repository.ts
          -> Prisma Client Singleton (src/config/prisma.ts) -> PostgreSQL
```

- **API Contract Documentation:** [coding_mentor_api.md](file:///D:/e-learning-project/e-learning_server/api/coding_mentor_api.md)
- **Domain Models:** [codingMentor.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/codingMentor.model.ts), [xp.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/xp.model.ts)

---

## 5. Verification Gates & Evidence

All database tests ran against isolated ephemeral PostgreSQL databases (`tmdemy_*_test_*`, dropped in `finally`) with zero mutations to local `tmdemy`.

| Verification Gate | Command | Result |
| :--- | :--- | :--- |
| **Prisma Validate** | `npx prisma validate` | **PASS (`0` errors)** |
| **TypeScript Strict** | `npx tsc --noEmit` | **PASS (`0` errors)** |
| **ESLint (All Created/Modified Files)** | `npx eslint ...` | **PASS (`0` errors, `0` warnings)** |
| **AI Code Mentor Phase 3 Red-Team E2E** | `npx tsx scripts/test_coding_mentor_p3_redteam.ts` ([test_coding_mentor_p3_redteam.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_coding_mentor_p3_redteam.ts)) | **PASS (`5 / 5` passed, `0` failed; ephemeral DB dropped)** |
| **AI Code Mentor Phase 1 Core Suite** | `npx tsx scripts/test_coding_mentor_p1.ts` ([test_coding_mentor_p1.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_coding_mentor_p1.ts)) | **PASS (`8 / 8` passed, `0` failed; ephemeral DB dropped)** |
| **Streak V2 Phase 1 Regression** | `npx tsx scripts/test_streak_v2_phase1.ts` | **PASS (`10 / 10` passed, `0` failed; ephemeral DB dropped)** |
| **Streak V2 Phase 2 Regression** | `npx tsx scripts/test_streak_v2_phase2.ts` | **PASS (`7 / 7` passed, `0` failed; ephemeral DB dropped)** |
| **Study Reminder V2 Regression** | `npx tsx scripts/test_rem_v2_suite.ts` | **PASS (`28 / 28` passed, `0` failed; ephemeral DB dropped)** |
