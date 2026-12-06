# TMdemy AI Tutor — Step 06: Student Conversation Management & Chat API Implementation Report

**Document Version:** 1.0.0  
**Phase:** Step 06 — AI Tutor Student Conversation Management & Chat API  
**Status:** **COMPLETED (PASS — 24/24 Unit Tests, 16/16 Integration Tests, Live E2E Smoke Test Passed, Zero Regressions)**  
**Date:** November 9, 2026  
**Scope:** `e-learning_server/` (Node.js / Express / TypeScript / Prisma ORM v6.4.1 / PostgreSQL 16.11 / pgvector v0.8.0)  
**Coordinating Services:** `ai-service/` (Python FastAPI on port 8001), Google Gemini GenAI (`@google/genai`), `recommendation-service/` (port 8000, untouched)  

---

## 1. Executive Summary

Step 06 establishes the **Student Conversation Management & Production Chat API** for the TMdemy E-Learning Platform. Connecting the Step 05 RAG engine (`answerLessonQuestionService`) with authenticated students, Step 06 delivers a secure, multi-turn, stateful conversation experience directly on video lesson pages.

### Key Milestones & Invariants:
1. **Course Access Entitlement Enforcement**:
   - Comprehensive entitlement verification via `verifyUserLessonAccessService`: checks Active Course Enrollment (`status === 'ACTIVE'`), Demo Lessons (`isDemo === true`), Free Courses (`price === 0`), Course Author (`course.authorId === userId`), and Platform Admin (`ADMIN`).
   - Unenrolled students are rejected with `403 Forbidden` (`AI_TUTOR_ACCESS_DENIED`).
2. **Strict Session Ownership & Privacy (Anti-Enumeration Guard)**:
   - Queries are strictly scoped to the authenticated student (`findAiTutorSessionById(sessionId, userId)`).
   - Inaccessible sessions return `404 Not Found` (`AI_TUTOR_SESSION_NOT_FOUND`) rather than `403`, eliminating session ID enumeration vectors.
3. **Safe Transaction Boundaries (Zero Long-Lived DB Locks)**:
   - Architectural invariant: Never hold a database transaction open while waiting for external network calls (Gemini GenAI or Python embedding microservice).
   - Messages are persisted in three discrete, safe stages:
     - Stage 1: Student message is written to `ai_tutor_messages` in PostgreSQL.
     - Stage 2: RAG orchestration executes outside any database transaction.
     - Stage 3: Assistant message with verified JSONB citations is written, session `updatedAt` is bumped, and default titles are auto-updated.
4. **Multi-Turn Context Invariant**:
   - Semantic retrieval (`POST /api/v1/embeddings/text` + pgvector `<=>`) is performed exclusively on the student's current question text to prevent vector search drift.
   - Grounded prompt generation includes the last 4-6 messages in a dedicated `<recent_conversation_history>` block, enabling natural follow-up questions while anchoring the model in retrieved chunks.
5. **Zero Regression & Full Test Coverage**:
   - Unit Test Suite: **24/24 PASS**
   - Integration Test Suite: **16/16 PASS**
   - Live E2E Smoke Test: **PASS** (SentenceTransformers MiniLM + PostgreSQL pgvector + Gemini + Sessions/Messages DB)
   - Step 04 Regression: **20/20 Unit PASS, 14/14 Integration PASS**
   - Step 05 Regression: **21/21 Unit PASS, 14/14 Integration PASS**
   - TG-05 Telegram Scheduler Regression: **158/158 PASS**
   - Prisma Schema: **Valid and clean**

---

## 2. Architecture & Layered Design

```text
HTTP Request
  └── Router: src/routes/aiTutor.route.ts
        └── Middlewares: verifyAccessToken, validateRouteUUIDParam, handleValidationErrors
              └── Controller: src/controller/aiTutor.controller.ts
                    └── Service: src/services/aiTutorChat.service.ts
                          ├── Verification: verifyUserLessonAccessService
                          ├── Step 05 RAG: answerLessonQuestionService
                          │     ├── Python AI Service (Port 8001): MiniLM 384-dim embeddings
                          │     ├── PostgreSQL pgvector: Cosine distance retrieval (<=>)
                          │     └── Gemini GenAI: Grounded pedagogical answer generation
                          └── Functional Repositories: src/repositories/aiTutor.repository.ts
                                └── Prisma Client Singleton: src/config/prisma.ts
                                      └── PostgreSQL: ai_tutor_sessions & ai_tutor_messages
```

---

## 3. Implemented REST Endpoints

All endpoints are mounted under `/api/v1/ai-tutor` with `verifyAccessToken`:

| Method | Endpoint | Description | Status Code |
| :--- | :--- | :--- | :--- |
| `POST` | `/lessons/:lessonId/sessions` | Create a new conversation session | `201 Created` |
| `GET` | `/lessons/:lessonId/sessions` | List student's sessions for lesson (paginated, with message counts) | `200 OK` |
| `GET` | `/sessions/:sessionId` | Get session details & chronological messages (paginated) | `200 OK` |
| `POST` | `/sessions/:sessionId/messages` | Submit student question, execute RAG, persist user + assistant messages | `200 OK` |
| `PATCH` | `/sessions/:sessionId` | Rename session or update active status | `200 OK` |
| `DELETE` | `/sessions/:sessionId` | Soft delete/archive (`?permanent=false`) or permanent delete (`?permanent=true`) | `200 OK` |

---

## 4. Course Access Entitlement & Security Model

The access rule is evaluated before any session operation:
```typescript
const normalizedRole = (role || '').toUpperCase()
const isAdmin = normalizedRole === 'ADMIN'
const isAuthor = lesson.course.authorId === userId
const isDemo = Boolean(lesson.isDemo)
const isFree = Number(lesson.course.price) === 0

if (isAdmin || isAuthor || isDemo || isFree) {
  let reason = 'ENROLLED'
  if (isAdmin) reason = 'ADMIN'
  else if (isAuthor) reason = 'COURSE_AUTHOR'
  else if (isDemo) reason = 'DEMO_LESSON'
  else if (isFree) reason = 'FREE_COURSE'
  return { canAccess: true, reason, lesson, course: lesson.course }
}

const enrollment = await findEnrollmentByUserAndCourse(userId, lesson.courseId)
if (enrollment && enrollment.status === 'ACTIVE') {
  return { canAccess: true, reason: 'ENROLLED', lesson, course: lesson.course }
}

throw new AiTutorAccessDeniedError(
  `Bạn cần ghi danh vào khóa học "${lesson.course.title}" để sử dụng trợ lý học tập AI Tutor cho bài học này.`
)
```

---

## 5. Safe Transaction Boundaries & RAG Flow

A critical requirement is avoiding long-lived database locks while waiting for external AI calls. The execution flow in `postStudentMessageService` follows:

```mermaid
sequenceDiagram
    autonumber
    actor Student
    participant API as Express Controller
    participant Service as aiTutorChat.service
    participant DB as PostgreSQL (Prisma)
    participant Python as Python AI Service (8001)
    participant Gemini as Google Gemini API

    Student->>API: POST /sessions/:sessionId/messages
    API->>Service: postStudentMessageService({ userId, sessionId, content })
    Service->>DB: findAiTutorSessionById(sessionId, userId)
    DB-->>Service: Session verified (Ownership OK, isActive OK)
    Service->>DB: verifyUserLessonAccessService(userId, lessonId)
    DB-->>Service: Access Entitlement Verified

    Note over Service,DB: Stage 1: Commit Student Message
    Service->>DB: createAiTutorMessage({ role: USER, content })
    DB-->>Service: User message committed

    Note over Service,Gemini: Stage 2: RAG Pipeline (NO DB TRANSACTION OPEN)
    Service->>Python: POST /api/v1/embeddings/text (Question)
    Python-->>Service: 384-dimensional query vector
    Service->>DB: findRelevantLessonChunks (pgvector <=>)
    DB-->>Service: Top-K lesson chunks with timestamps
    Service->>Gemini: generateContent (bounded prompt + history)
    Gemini-->>Service: Grounded answer with [CHUNK:uuid] tags

    Note over Service,DB: Stage 3: Commit Assistant Message & Update Session
    Service->>DB: createAiTutorMessage({ role: ASSISTANT, content, citations })
    Service->>DB: touchAiTutorSessionTimestamp(sessionId, updatedTitle)
    Service-->>API: PostMessageResultDto
    API-->>Student: 200 OK (userMessage, assistantMessage, citations, retrieval)
```

---

## 6. Multi-Turn Context Prompt Formatting

In `src/services/aiTutorPrompt.ts`, when `recentMessages` is provided, a dedicated `<recent_conversation_history>` block is injected:

```text
<lesson_metadata>
Khóa học: Kiến trúc Vector Database và AI Tutor TMdemy
Bài học: Bài giảng: Vector Search và AI Chat
</lesson_metadata>

<recent_conversation_history>
Học viên: Sentence Transformers và PostgreSQL pgvector kết hợp với nhau như thế nào trong AI Tutor?
Trợ lý AI: Trong hệ thống AI Tutor, sự kết hợp giữa Sentence Transformers và PostgreSQL pgvector diễn ra theo cơ chế...
</recent_conversation_history>

<retrieved_lesson_context>
[CHUNK:48b3020f-36e4-4f57-8a03-7f0073860f25] (Mốc thời gian: 00:45 -> 01:30)
Mô hình embedding all-MiniLM-L6-v2 và paraphrase-multilingual-MiniLM-L12-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng...
</retrieved_lesson_context>

<student_question>
Mô hình sinh ra bao nhiêu chiều vector?
</student_question>
```

This ensures:
1. Vector similarity search remains sharp and focused on the latest question.
2. Gemini understands follow-up context (e.g. pronouns like "nó", "mô hình này").
3. Prompt injection protections remain intact with XML boundary tags.

---

## 7. Test Verification & Results

### 7.1 Unit Test Suite (`scripts/test_step06_unit_suite.ts`)
- **Result:** **24/24 PASSED (0 FAILED)**
- **Coverage:**
  - Group 1: Session Schemas (`createAiTutorSessionSchema`, `updateAiTutorSessionSchema`).
  - Group 2: Message & Query Schemas (`postStudentMessageSchema`, `listSessionsQuerySchema`, `listMessagesQuerySchema`).
  - Group 3: Domain Error Status Codes & Codes (`AiTutorAccessDeniedError`, `AiTutorLessonNotFoundError`, `AiTutorSessionNotFoundError`, `AiTutorSessionInactiveError`, `AiTutorChatValidationError`).
  - Group 4: Multi-Turn Prompt Generation & Citation Extraction.

### 7.2 Integration Test Suite (`scripts/test_step06_integration_suite.ts`)
- **Result:** **16/16 PASSED (0 FAILED)**
- **Coverage:**
  - Group 1: Course Access Entitlement & Role Verification (Enrolled, Unenrolled 403, Demo Lesson, Free Course, Author, Admin).
  - Group 2: Session Ownership & Anti-Enumeration (Student B receives 404 accessing Student A's session).
  - Group 3: Message Creation, RAG Execution & Citations Persistence.
  - Group 4: Multi-Turn Follow-Up & Chronological Ordering.
  - Group 5: Session Invalidation, Rename & Deletion Lifecycle (Soft delete vs Permanent delete with cascade).

### 7.3 Live E2E Smoke Test (`scripts/test_step06_e2e_smoke.ts`)
- **Result:** **PASSED**
- **Live Components Tested:**
  - Python AI Microservice: SentenceTransformers MiniLM on port 8001.
  - PostgreSQL 16 `pgvector`: Cosine distance retrieval (`<=>`).
  - Google Gemini GenAI: Grounded answer generation.
  - PostgreSQL DB: Session creation, message persistence with JSONB citations, multi-turn follow-up (latency: 1097 ms), auto-title update, archival, cascade deletion, clean fixture teardown.

### 7.4 Regression Test Matrix
| Test Suite | Command | Result | Notes |
| :--- | :--- | :--- | :--- |
| **Prisma Validation** | `npx prisma validate` | **VALID** | Schema is valid and clean |
| **Step 04 Unit Suite** | `npx tsx scripts/test_step04_unit_suite.ts` | **20/20 PASS** | Indexing pipeline unit tests pass |
| **Step 04 Integration Suite** | `npx tsx scripts/test_step04_integration_suite.ts` | **14/14 PASS** | Transcript indexing integration passes |
| **Step 05 Unit Suite** | `npx tsx scripts/test_step05_unit_suite.ts` | **21/21 PASS** | RAG engine unit tests pass |
| **Step 05 Integration Suite** | `npx tsx scripts/test_step05_integration_suite.ts` | **14/14 PASS** | pgvector retrieval & Gemini integration passes |
| **TG-05 Telegram Suite** | `npx tsx scripts/test_tg05_telegram_scheduling_suite.ts` | **158/158 PASS** | Telegram bot & report scheduler passes |
| **Step 06 Unit Suite** | `npx tsx scripts/test_step06_unit_suite.ts` | **24/24 PASS** | Chat API unit tests pass |
| **Step 06 Integration Suite** | `npx tsx scripts/test_step06_integration_suite.ts` | **16/16 PASS** | Chat API integration tests pass |

---

## 8. Artifacts Created & Modified

### Modified Files:
- [aiTutor.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/aiTutor.model.ts): Added session & message schemas, DTOs, query schemas.
- [aiTutor.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/aiTutor.repository.ts): Added session CRUD, access entitlement check, message persistence with JSONB citations, paginated listing.
- [aiTutorPrompt.ts](file:///D:/e-learning-project/e-learning_server/src/services/aiTutorPrompt.ts): Added multi-turn prompt formatting (`<recent_conversation_history>`).
- [aiTutorRag.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/aiTutorRag.service.ts): Integrated `recentMessages` into prompt assembly.
- [aiTutor.controller.ts](file:///D:/e-learning-project/e-learning_server/src/controller/aiTutor.controller.ts): Implemented 6 student conversation controllers.
- [aiTutor.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/aiTutor.route.ts): Mounted all 6 student routes with authentication and route UUID validation.
- [AI_TUTOR_API_DRAFT.md](file:///D:/e-learning-project/e-learning_server/api/ai-tutor/AI_TUTOR_API_DRAFT.md): Updated status to v1.6.0 with implemented Step 06 references.

### Created Files:
- [aiTutorChat.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/aiTutorChat.service.ts): Complete student conversation business logic, entitlement verification, safe transaction boundaries, multi-turn history.
- [test_step06_unit_suite.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step06_unit_suite.ts): 24 unit test cases.
- [test_step06_integration_suite.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step06_integration_suite.ts): 16 integration test cases.
- [test_step06_e2e_smoke.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step06_e2e_smoke.ts): Complete live end-to-end smoke test script.
- [AI_TUTOR_CHAT_API.md](file:///D:/e-learning-project/e-learning_server/api/ai-tutor/AI_TUTOR_CHAT_API.md): Frontend developer API documentation and video seeking integration guide.
- [STEP_06_CHAT_IMPLEMENTATION.md](file:///D:/e-learning-project/e-learning_server/docs/ai-tutor/STEP_06_CHAT_IMPLEMENTATION.md): Comprehensive implementation report.

---

## 9. Conclusion & Frontend Handoff

Step 06 completes the backend architecture for TMdemy AI Tutor. The API is production-ready, highly secure, fully covered by automated tests, and backwards-compatible with the existing database and services.

Next.js frontend engineers can now integrate the chat window into the video lesson page following the guide in [AI_TUTOR_CHAT_API.md](file:///D:/e-learning-project/e-learning_server/api/ai-tutor/AI_TUTOR_CHAT_API.md).

