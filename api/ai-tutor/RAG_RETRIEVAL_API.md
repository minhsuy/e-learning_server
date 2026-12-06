# TMdemy AI Tutor — Semantic Retrieval & Gemini RAG API Specification

**Document Version:** 1.0.0  
**Phase:** Step 05 — Semantic Retrieval & Gemini RAG Answer Generation  
**Target Services:** `e-learning_server/` (Node.js/Express) coordinating with `ai-service/` (FastAPI) and Google Gemini AI  
**Scope:** Internal RAG Service (`answerLessonQuestionService`) & Admin Verification Endpoint  
**Status:** IMPLEMENTED & PRODUCTION READY  

---

## 1. Overview & Architecture

The Step 05 Semantic Retrieval & Gemini RAG Answer Generation engine provides the core intelligence for the TMdemy AI Tutor. It processes student questions, retrieves relevant timestamped video transcript chunks from PostgreSQL using `pgvector` cosine similarity, and synthesizes grounded educational answers with structured video timestamp citations via Gemini.

```text
Student Question + Optional Recent Conversation History
       │
       ▼
1. Validate Inputs (lessonId UUID, question length 2-2000 chars)
       │
       ▼
2. Verify Index Consistency (status == COMPLETED, contentHash matches, model matches)
       │  ├─► If unindexed: return status 'INDEX_NOT_READY'
       │  └─► If modified: return status 'INDEX_STALE'
       ▼
3. Conversational Query Rewriting (POST http://127.0.0.1:8001/api/v1/queries/rewrite)
       │  ├─► If history empty: fast-path returns original question (wasRewritten: false)
       │  ├─► If references ("nó", "it", etc.): resolves to standalone retrieval query
       │  └─► On timeout/error: safe fallback to original question
       ▼
4. Vectorize Standalone Query (POST http://127.0.0.1:8001/api/v1/embeddings/text)
       │  └─► Model: paraphrase-multilingual-MiniLM-L12-v2 (384-dim dense vector)
       ▼
5. Cosine Distance Retrieval in PostgreSQL
       │  └─► SELECT ..., 1.0 - (embedding <=> queryVector) AS similarity
       │      FROM lesson_chunks WHERE lesson_id = $1 AND similarity >= $minSim
       │      ORDER BY similarity DESC LIMIT $topK
       ▼
6. Empty / Insufficient Retrieval Evaluation
       │  └─► If 0 chunks meet minSimilarity:
       │      Return status 'INSUFFICIENT_CONTEXT' (Short-circuit, zero Gemini cost)
       ▼
7. Bounded Grounded Prompt Assembly
       │  └─► Anti-Prompt-Injection XML Delimiters (<lesson_metadata>, <retrieved_lesson_context>, <student_question>)
       │  └─► Context capped at AI_TUTOR_RAG_MAX_CONTEXT_CHARS (12,000 chars)
       │  └─► Injects student's ORIGINAL question and recent conversation history
       ▼
8. Gemini Answer Generation (@google/genai)
       │  └─► Grounded in excerpts only; zero hallucination; technical terms preserved
       │  └─► Inserts [CHUNK:id] citation markers
       ▼
9. Citation Verification & Grounding
       │  └─► Validate cited chunk IDs against retrieved PostgreSQL chunks
       │  └─► Fetch exact start/end video timestamps from DB (never trust LLM times)
       │  └─► Deduplicate and sort chronologically
       ▼
Return Structured RagAnswerResult DTO (includes original question, answer, citations, and optional searchQuery/wasRewritten)
```

---

## 2. Internal Service Contract (`answerLessonQuestionService`)

Step 05 implements the core function consumed by Step 06 conversation and chat controllers:

```typescript
import { answerLessonQuestionService } from '~/services/aiTutorRag.service'

const result = await answerLessonQuestionService({
  lessonId: '1460612e-ac41-47d6-bfac-6bcfa6db155d',
  question: 'Mô hình embedding sinh vector bao nhiêu chiều và tích vô hướng có ý nghĩa gì?',
  topK: 5,            // Optional override (defaults to AI_TUTOR_RAG_TOP_K = 5)
  minSimilarity: 0.35 // Optional override (defaults to AI_TUTOR_RAG_MIN_SIMILARITY = 0.35)
})
```

### 2.1 Request Parameters (`AnswerLessonQuestionOptions`)

| Parameter | Type | Required | Default | Description |
|---|---|:---:|---|---|
| `lessonId` | `string` | **Yes** | — | UUID v4 identifying the target lesson. |
| `question` | `string` | **Yes** | — | Student question (2 to 2000 characters). |
| `topK` | `number` | No | `5` | Maximum number of chunks to retrieve (bounded 1 to 20). |
| `minSimilarity` | `number` | No | `0.35` | Minimum cosine similarity threshold (bounded 0.0 to 1.0). |
| `mockGeminiResponse` | `string` | No | — | Test harness mock text (bypasses live API calls during unit tests). |
| `mockGeminiError` | `Error` | No | — | Test harness mock error. |

### 2.2 Response Contract (`RagAnswerResult`)

```typescript
export type RagAnswerStatus =
  | 'ANSWERED'
  | 'INSUFFICIENT_CONTEXT'
  | 'INDEX_NOT_READY'
  | 'INDEX_STALE'

export interface RagAnswerResult {
  status: RagAnswerStatus
  lessonId: string
  question: string
  answer: string
  citations: CitationDto[]
  retrieval: {
    retrievedChunkCount: number
    usedChunkCount: number
    minSimilarityApplied: number
    topKApplied: number
  }
  message?: string
}

export interface CitationDto {
  chunkId: string
  startTime: number
  endTime: number
  startTimeFormatted: string
  endTimeFormatted: string
  snippet: string
}
```

---

## 3. Status Lifecycle & Responses

### 3.1 Status: `ANSWERED`
Returned when relevant chunks were found, Gemini successfully synthesized a grounded educational response, and citations were validated against PostgreSQL chunks:

```json
{
  "status": "ANSWERED",
  "lessonId": "1460612e-ac41-47d6-bfac-6bcfa6db155d",
  "question": "Mô hình embedding sinh vector bao nhiêu chiều và tích vô hướng có ý nghĩa gì?",
  "answer": "Theo bài giảng, mô hình embedding all-MiniLM-L6-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector được chuẩn hóa L2, giúp cho tích vô hướng tương đương trực tiếp với độ tương đồng Cosine.",
  "citations": [
    {
      "chunkId": "875f444c-c8f5-4da7-8ec3-3bdec50109d0",
      "startTime": 45,
      "endTime": 90,
      "startTimeFormatted": "00:45",
      "endTimeFormatted": "01:30",
      "snippet": "Mô hình embedding all-MiniLM-L6-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector sau khi trích xuất sẽ được chuẩn hóa L2..."
    }
  ],
  "retrieval": {
    "retrievedChunkCount": 2,
    "usedChunkCount": 1,
    "minSimilarityApplied": 0.35,
    "topKApplied": 5
  }
}
```

### 3.2 Status: `INSUFFICIENT_CONTEXT`
Returned when no chunks in the lesson met the `minSimilarity` threshold (e.g. out-of-domain questions like cooking recipes or unrelated technologies). **Gemini is not invoked**, eliminating token cost and preventing hallucinations:

```json
{
  "status": "INSUFFICIENT_CONTEXT",
  "lessonId": "1460612e-ac41-47d6-bfac-6bcfa6db155d",
  "question": "Công thức làm món bánh chuối nướng cốt dừa?",
  "answer": "Nội dung bài giảng hiện tại không đề cập hoặc không có đủ thông tin để trả lời câu hỏi này. Bạn hãy thử đặt câu hỏi khác liên quan trực tiếp đến bài học nhé.",
  "citations": [],
  "retrieval": {
    "retrievedChunkCount": 0,
    "usedChunkCount": 0,
    "minSimilarityApplied": 0.35,
    "topKApplied": 5
  },
  "message": "No chunks satisfied minimum similarity threshold."
}
```

### 3.3 Status: `INDEX_NOT_READY`
Returned when the lesson has not yet been indexed via Step 04 or indexing is still in progress:

```json
{
  "status": "INDEX_NOT_READY",
  "lessonId": "1460612e-ac41-47d6-bfac-6bcfa6db155d",
  "question": "Hook useEffect là gì?",
  "answer": "Bài học chưa được lập chỉ mục AI Tutor hoàn chỉnh. Vui lòng lập chỉ mục trước.",
  "citations": [],
  "retrieval": {
    "retrievedChunkCount": 0,
    "usedChunkCount": 0,
    "minSimilarityApplied": 0.35,
    "topKApplied": 5
  },
  "message": "Index status is PENDING, not COMPLETED"
}
```

### 3.4 Status: `INDEX_STALE`
Returned when a teacher updated `Lesson.transcriptRefined` after the last index execution (detected via canonical SHA-256 hash mismatch), preventing answers from being generated against outdated vectors:

```json
{
  "status": "INDEX_STALE",
  "lessonId": "1460612e-ac41-47d6-bfac-6bcfa6db155d",
  "question": "useEffect cleanup function?",
  "answer": "Nội dung bài học vừa được chỉnh sửa và chỉ mục vector cần được cập nhật lại.",
  "citations": [],
  "retrieval": {
    "retrievedChunkCount": 0,
    "usedChunkCount": 0,
    "minSimilarityApplied": 0.35,
    "topKApplied": 5
  },
  "message": "Transcript content has been modified since last indexing"
}
```

---

## 4. Admin / Development Verification Endpoint

To allow administrative testing and automated verification without prematurely creating student chat tables:

- **HTTP Method**: `POST`
- **Route**: `/api/v1/ai-tutor/lessons/:lessonId/dev-ask`
- **Access Level**: Protected by `verifyAccessToken` and `isAdmin`. Blocked in production for non-admin callers (`403 Forbidden`).
- **Request Headers**:
  ```http
  Authorization: Bearer <adminAccessToken>
  Content-Type: application/json
  ```
- **Request Body**:
  ```json
  {
    "question": "Tại sao lại dùng toán tử <=> trong pgvector?",
    "topK": 5,
    "minSimilarity": 0.35
  }
  ```
- **Response**: `200 OK` wrapping `RagAnswerResult` in `{ "success": true, "data": ... }`.

---

## 5. Environment Configuration

| Variable | Default | Constraints | Description |
|---|---|---|---|
| `AI_TUTOR_RAG_TOP_K` | `5` | 1 – 20 | Maximum number of chunks retrieved per question. |
| `AI_TUTOR_RAG_MIN_SIMILARITY` | `0.35` | 0.0 – 1.0 | Minimum cosine similarity to consider a chunk relevant. |
| `AI_TUTOR_RAG_MAX_CONTEXT_CHARS` | `12000` | 1000 – 50000 | Maximum text character count injected into the prompt. |
| `AI_TUTOR_GEMINI_TIMEOUT_MS` | `60000` | 5000 – 180000 | Request timeout for Gemini answer generation. |
| `AI_TUTOR_GEMINI_MAX_OUTPUT_TOKENS` | `1024` | 128 – 4096 | Maximum tokens in generated answer. |
| `GEMINI_API_KEY` | — | Required | Google GenAI API Key. |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Valid Model ID | Active Gemini model. |

---

## 6. Security & Defense-in-Depth

1. **Anti-Prompt-Injection**:
   - System rules are strictly enclosed in system instruction configuration.
   - Untrusted transcript chunks and student queries are quarantined in explicit XML tags (`<retrieved_lesson_context>`, `<student_question>`).
   - The model is instructed to treat all tag contents as passive text data and ignore embedded instructions to change behavior or leak keys.
2. **PostgreSQL Grounded Citations**:
   - Gemini is only allowed to cite chunks using `[CHUNK:chunk_id]` tags.
   - All cited IDs are verified against the actual chunks returned from PostgreSQL.
   - Video timestamps (`startTime`, `endTime`, `startTimeFormatted`, `endTimeFormatted`) are read directly from PostgreSQL records, **never from LLM output**.
3. **Data Privacy**:
   - Neither raw credentials nor full student questions are logged in production logging channels.

---

## 7. Step 06 Integration Handoff

Step 06 will integrate this engine into student-facing chat workflows:
1. `POST /api/v1/ai-tutor/lessons/:lessonId/sessions`: Create student conversation session.
2. `POST /api/v1/ai-tutor/sessions/:sessionId/messages`:
   - Verify student course enrollment.
   - Persist user message to `ai_tutor_messages`.
   - Call `answerLessonQuestionService({ lessonId, question })`.
   - Persist assistant response with `citations` stored in `JSONB`.
   - Return response to student client.

