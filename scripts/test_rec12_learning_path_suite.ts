/**
 * TMdemy — REC-12 Personalized Learning Path Gateway, Persistence & Progress Sync Suite
 *
 * Self-isolating test runner:
 * - Provisions an ephemeral PostgreSQL database (`tmdemy_rec12_test_<hex>`), deploys all
 *   Prisma migrations, starts an in-process mock REC-11 FastAPI HTTP server + real Express
 *   app via `--worker`, executes 22 end-to-end test scenarios, and drops the ephemeral DB on exit.
 * - Guarantees local `tmdemy` remains 100% untouched.
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { CourseLevel, CourseStatus, CourseType, EEnrollmentStatus, UserRole, UserStatus } from '@prisma/client'
import { createApp } from '~/app'
import { prisma } from '~/config/prisma'
import { RecommendationMicroserviceClient } from '~/services/recommendationClient.service'
import { generateLearningPathPreviewService } from '~/services/learningPath.service'

const TEST_API_KEY = 'rec12-isolated-secret-key-999'

interface MockPythonControl {
  mode: 'ok' | '503' | '401' | '422' | 'timeout'
  lastApiKey: string | null
  lastPayload: Record<string, unknown> | null
  responseFactory: (body: Record<string, unknown>) => Record<string, unknown>
}

interface TestResult {
  id: number
  name: string
  passed: boolean
  detail?: string
}

async function startMockPythonServer(control: MockPythonControl): Promise<{
  server: http.Server
  baseUrl: string
  port: number
}> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      control.lastApiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : null

      let parsedBody: Record<string, unknown> = {}
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        if (raw) parsedBody = JSON.parse(raw) as Record<string, unknown>
      } catch {
        parsedBody = {}
      }
      control.lastPayload = parsedBody

      if (control.mode === 'timeout') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true }))
          }
        }, 5000)
        return
      }

      if (control.mode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ detail: 'Recommendation engine is currently unavailable.' }))
        return
      }

      if (control.mode === '401') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ detail: 'Invalid X-API-Key header.' }))
        return
      }

      if (control.mode === '422') {
        res.writeHead(422, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            detail: 'Request validation failed',
            validation_errors: [{ loc: ['body', 'target_goal'], msg: 'insufficient signal' }]
          })
        )
        return
      }

      if (req.method === 'POST' && req.url === '/api/v1/recommendations/learning-path') {
        const payload = control.responseFactory(parsedBody)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ detail: 'Not found' }))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${addr.port}`, port: addr.port }
}

async function runWorkerSuite(): Promise<void> {
  const results: TestResult[] = []
  const record = (id: number, name: string, fn: () => Promise<void> | void) =>
    Promise.resolve()
      .then(fn)
      .then(() => {
        results.push({ id, name, passed: true })
        console.log(`  ✓ [PASS] #${id}: ${name}`)
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        results.push({ id, name, passed: false, detail: msg })
        console.error(`  ✗ [FAIL] #${id}: ${name} -> ${msg}`)
      })

  const jwtSecret = process.env.JWT_SECRECT_ACCESS_TOKEN || 'rec12-test-jwt-secret'
  const signToken = (userId: string, role = 'user') => jwt.sign({ userId, role }, jwtSecret, { expiresIn: '1h' })

  // Seed isolated users, category, and 4 courses (3 APPROVED + 1 DESTROYED/PENDING)
  const teacherId = randomUUID()
  const learnerAId = randomUUID()
  const learnerBId = randomUUID()
  const categoryId = randomUUID()
  const course1Id = randomUUID()
  const course2Id = randomUUID()
  const course3Id = randomUUID()
  const destroyedCourseId = randomUUID()

  await prisma.user.createMany({
    data: [
      {
        id: teacherId,
        username: 'teacher_rec12',
        email: 'secret.teacher.email@tmdemy.test',
        password: 'hashed_password_placeholder',
        role: UserRole.TEACHER,
        status: UserStatus.ACTIVE,
        isVerified: true
      },
      {
        id: learnerAId,
        username: 'learner_a_rec12',
        email: 'learner.a@tmdemy.test',
        password: 'hashed_password_placeholder',
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        isVerified: true
      },
      {
        id: learnerBId,
        username: 'learner_b_rec12',
        email: 'learner.b@tmdemy.test',
        password: 'hashed_password_placeholder',
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        isVerified: true
      }
    ]
  })

  await prisma.category.create({
    data: {
      id: categoryId,
      name: 'Lập trình web',
      slug: 'lap-trinh-web-rec12',
      createdById: teacherId
    }
  })

  await prisma.course.createMany({
    data: [
      {
        id: course1Id,
        title: 'Nền tảng React & TypeScript',
        slug: 'nen-tang-react-ts-rec12',
        image: 'https://cdn.tmdemy.test/c1.jpg',
        price: 299000,
        oldPrice: 499000,
        type: CourseType.PAID,
        status: CourseStatus.APPROVED,
        level: CourseLevel.BEGINNER,
        categoryId,
        authorId: teacherId,
        isDestroyed: false
      },
      {
        id: course2Id,
        title: 'Node.js & Express API Thực Chiến',
        slug: 'nodejs-express-api-rec12',
        image: 'https://cdn.tmdemy.test/c2.jpg',
        price: 450000,
        oldPrice: 650000,
        type: CourseType.PAID,
        status: CourseStatus.APPROVED,
        level: CourseLevel.INTERMEDIATE,
        categoryId,
        authorId: teacherId,
        isDestroyed: false
      },
      {
        id: course3Id,
        title: 'Kiến trúc Microservices & System Design',
        slug: 'microservices-system-design-rec12',
        image: 'https://cdn.tmdemy.test/c3.jpg',
        price: 750000,
        oldPrice: 999000,
        type: CourseType.PAID,
        status: CourseStatus.APPROVED,
        level: CourseLevel.ADVANCED,
        categoryId,
        authorId: teacherId,
        isDestroyed: false
      },
      {
        id: destroyedCourseId,
        title: 'Khóa học đã bị xóa mềm',
        slug: 'khoa-hoc-da-xoa-rec12',
        image: '',
        price: 999000,
        oldPrice: 999000,
        type: CourseType.PAID,
        status: CourseStatus.APPROVED,
        level: CourseLevel.BEGINNER,
        categoryId,
        authorId: teacherId,
        isDestroyed: true
      }
    ]
  })

  // Start Mock Python REC-11 server on a dynamic local port
  const mockControl: MockPythonControl = {
    mode: 'ok',
    lastApiKey: null,
    lastPayload: null,
    responseFactory: (body) => {
      const targetGoal = typeof body.target_goal === 'string' ? body.target_goal : null
      const currentLevel = typeof body.current_level === 'string' ? body.current_level : 'BEGINNER'
      return {
        strategy_used: 'hybrid_goal_profile_path',
        current_level: currentLevel,
        target_goal: targetGoal,
        total_courses: 4,
        total_estimated_hours: 46.0,
        estimated_weeks: 7.7,
        total_estimated_price: 2498000.0,
        milestones: [
          {
            stage_index: 1,
            stage_label: 'Giai đoạn 1: Nền tảng (Beginner)',
            target_level: 'BEGINNER',
            course_count: 2,
            estimated_hours: 16.0,
            estimated_weeks: 2.7
          },
          {
            stage_index: 2,
            stage_label: 'Giai đoạn 2: Ứng dụng thực tế (Intermediate)',
            target_level: 'INTERMEDIATE',
            course_count: 1,
            estimated_hours: 12.0,
            estimated_weeks: 2.0
          },
          {
            stage_index: 3,
            stage_label: 'Giai đoạn 3: Chuyên sâu (Advanced)',
            target_level: 'ADVANCED',
            course_count: 1,
            estimated_hours: 18.0,
            estimated_weeks: 3.0
          }
        ],
        steps: [
          {
            step_order: 1,
            stage_index: 1,
            stage_label: 'Giai đoạn 1: Nền tảng (Beginner)',
            course_id: course1Id,
            title: 'Stale Title C1',
            category_name: 'Lập trình web',
            category_id: categoryId,
            level: 'BEGINNER',
            price: 100000,
            is_in_progress: false,
            current_progress: 0,
            estimated_hours: 10.0,
            relevance_score: 0.9512,
            explanation: 'Khóa học nền tảng phù hợp với mục tiêu Fullstack.'
          },
          {
            step_order: 2,
            stage_index: 1,
            stage_label: 'Giai đoạn 1: Nền tảng (Beginner)',
            course_id: destroyedCourseId,
            title: 'Deleted Course Should Be Filtered Out',
            category_name: 'Lập trình web',
            category_id: categoryId,
            level: 'BEGINNER',
            price: 999000,
            is_in_progress: false,
            current_progress: 0,
            estimated_hours: 6.0,
            relevance_score: 0.91,
            explanation: 'Should be excluded during PostgreSQL hydration.'
          },
          {
            step_order: 3,
            stage_index: 2,
            stage_label: 'Giai đoạn 2: Ứng dụng thực tế (Intermediate)',
            course_id: course2Id,
            title: 'Stale Title C2',
            category_name: 'Lập trình web',
            category_id: categoryId,
            level: 'INTERMEDIATE',
            price: 200000,
            is_in_progress: false,
            current_progress: 0,
            estimated_hours: 12.0,
            relevance_score: 0.8845,
            explanation: 'Xây dựng REST API bài bản ở giai đoạn trung cấp.'
          },
          {
            step_order: 4,
            stage_index: 3,
            stage_label: 'Giai đoạn 3: Chuyên sâu (Advanced)',
            course_id: course3Id,
            title: 'Stale Title C3',
            category_name: 'Lập trình web',
            category_id: categoryId,
            level: 'ADVANCED',
            price: 300000,
            is_in_progress: false,
            current_progress: 0,
            estimated_hours: 18.0,
            relevance_score: 0.841,
            explanation: 'Nâng cao kiến trúc hệ thống và microservices.'
          }
        ],
        models_used: ['bm25', 'e5_small'],
        inference_latency_ms: 4.25
      }
    }
  }

  const mockPy = await startMockPythonServer(mockControl)
  process.env.RECOMMENDATION_SERVICE_URL = mockPy.baseUrl
  process.env.RECOMMENDATION_API_KEY = TEST_API_KEY
  process.env.RECOMMENDATION_TIMEOUT_MS = '500'
  process.env.RECOMMENDATION_ENABLED = 'true'

  // Point defaultRecommendationClient's config to our mock server (since singleton loaded at import)
  const { defaultRecommendationClient } = await import('~/services/recommendationClient.service')
  const mutableClient = defaultRecommendationClient as unknown as {
    config: { serviceUrl: string; apiKey: string; timeoutMs: number; enabled: boolean }
  }
  mutableClient.config = {
    serviceUrl: mockPy.baseUrl,
    apiKey: TEST_API_KEY,
    timeoutMs: 600,
    enabled: true
  }

  const app = createApp()
  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv))
  })
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}/api/learning-paths`

  const tokenA = signToken(learnerAId)
  const tokenB = signToken(learnerBId)

  let savedPathId1 = ''
  let savedPathId2 = ''

  console.log(`\n=== REC-12 PERSONALIZED LEARNING PATH SUITE (Isolated DB) ===`)

  try {
    // 1–4: 401 Unauthorized without JWT on all 4 routes
    await record(1, 'POST /generate rejects unauthenticated request with 401', async () => {
      const res = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      assert.equal(res.status, 401)
    })

    await record(2, 'POST / rejects unauthenticated request with 401', async () => {
      const res = await fetch(`${baseUrl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      assert.equal(res.status, 401)
    })

    await record(3, 'GET /me rejects unauthenticated request with 401', async () => {
      const res = await fetch(`${baseUrl}/me`)
      assert.equal(res.status, 401)
    })

    await record(4, 'DELETE /:pathId rejects unauthenticated request with 401', async () => {
      const res = await fetch(`${baseUrl}/${randomUUID()}`, { method: 'DELETE' })
      assert.equal(res.status, 401)
    })

    // 5–9: 400 Validation errors
    await record(5, 'POST /generate rejects invalid current_level with 400', async () => {
      const res = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', current_level: 'EXPERT' })
      })
      assert.equal(res.status, 400)
    })

    await record(6, 'POST /generate rejects out-of-bounds weekly_hours (0.5 and 61) with 400', async () => {
      const resLow = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', weekly_hours: 0.5 })
      })
      const resHigh = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', weekly_hours: 61 })
      })
      assert.equal(resLow.status, 400)
      assert.equal(resHigh.status, 400)
    })

    await record(7, 'POST /generate rejects out-of-bounds max_courses (1 and 16) with 400', async () => {
      const resLow = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', max_courses: 1 })
      })
      const resHigh = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', max_courses: 16 })
      })
      assert.equal(resLow.status, 400)
      assert.equal(resHigh.status, 400)
    })

    await record(8, 'POST /generate rejects target_goal > 300 chars and preferred_topics > 10 items / > 100 chars', async () => {
      const resLongGoal = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'x'.repeat(301) })
      })
      const resTooManyTopics = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          target_goal: 'Web Dev',
          preferred_topics: Array.from({ length: 11 }, (_, i) => `topic${i}`)
        })
      })
      const resLongTopic = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Web Dev', preferred_topics: ['t'.repeat(101)] })
      })
      assert.equal(resLongGoal.status, 400)
      assert.equal(resTooManyTopics.status, 400)
      assert.equal(resLongTopic.status, 400)
    })

    await record(9, 'POST /generate returns 400 when goal, preferences, and user profile are all empty', async () => {
      const res = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ current_level: 'BEGINNER', weekly_hours: 6 })
      })
      const json = (await res.json()) as { success: boolean; statusCode: number; message: string }
      assert.equal(res.status, 400)
      assert.equal(json.success, false)
    })

    // 10: GET /me when no saved path exists
    await record(10, 'GET /me returns { path: null } and Cache-Control: private, no-store when no path exists', async () => {
      const res = await fetch(`${baseUrl}/me`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const json = (await res.json()) as { success: boolean; data: { path: unknown } }
      assert.equal(res.status, 200)
      assert.equal(json.success, true)
      assert.equal(json.data.path, null)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
    })

    // 11: POST /generate preview hydration, monotonic order, live price, author.email stripped
    await record(
      11,
      'POST /generate hydrates live courses, filters destroyed course, recalculates totals, strips author.email',
      async () => {
        const res = await fetch(`${baseUrl}/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
          body: JSON.stringify({
            target_goal: 'Trở thành Fullstack React & Node.js Developer',
            preferred_category_names: ['Lập trình web'],
            preferred_topics: ['React', 'Node.js'],
            current_level: 'BEGINNER',
            weekly_hours: 8,
            max_courses: 6
          })
        })
        const json = (await res.json()) as {
          success: boolean
          data: {
            total_courses: number
            total_estimated_hours: number
            estimated_weeks: number
            total_estimated_price: number
            milestones: Array<{ stage_index: number; course_count: number; estimated_hours: number }>
            steps: Array<{
              step_order: number
              course_id: string
              course: Record<string, unknown> & { author?: Record<string, unknown> }
            }>
          }
        }

        assert.equal(res.status, 200)
        assert.equal(res.headers.get('cache-control'), 'private, no-store')
        assert.equal(mockControl.lastApiKey, TEST_API_KEY)
        assert.equal(json.success, true)
        // Destroyed course filtered out -> 3 courses remain
        assert.equal(json.data.total_courses, 3)
        assert.deepEqual(
          json.data.steps.map((s) => s.step_order),
          [1, 2, 3]
        )
        assert.deepEqual(
          json.data.steps.map((s) => s.course_id),
          [course1Id, course2Id, course3Id]
        )
        // Live DB titles and exact integer sum of live DB prices: 299000 + 450000 + 750000 = 1499000
        assert.equal(json.data.steps[0].course.title, 'Nền tảng React & TypeScript')
        assert.equal(json.data.total_estimated_price, 1499000)
        assert.equal(json.data.total_estimated_hours, 40) // 10 + 12 + 18
        assert.equal(json.data.estimated_weeks, 5) // 40 / 8 = 5.0
        assert.equal(json.data.milestones.length, 3)
        assert.equal(json.data.milestones[0].course_count, 1)
        assert.equal(json.data.milestones[0].estimated_hours, 10)
        // Strictly omit author.email PII
        for (const step of json.data.steps) {
          assert(step.course.author, 'author should be present')
          assert.equal('email' in step.course.author, false, 'author.email must NEVER be exposed')
          assert.equal(step.course.author.username, 'teacher_rec12')
        }
      }
    )

    // 12: POST /generate does NOT persist to DB
    await record(12, 'POST /generate preview does not persist rows to learning_paths', async () => {
      const count = await prisma.learningPath.count({ where: { userId: learnerAId } })
      assert.equal(count, 0)
    })

    // 13: POST / persists active path (201 Created)
    await record(13, 'POST / generates and saves active learning path atomically (201 Created)', async () => {
      const res = await fetch(`${baseUrl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          target_goal: 'Lộ trình Fullstack Web',
          preferred_category_names: ['Lập trình web'],
          preferred_topics: ['React', 'Node.js'],
          current_level: 'BEGINNER',
          weekly_hours: 10,
          max_courses: 6
        })
      })
      const json = (await res.json()) as {
        success: boolean
        statusCode: number
        data: {
          id: string
          _id: string
          is_active: boolean
          total_courses: number
          total_estimated_price: number
          completedCoursesCount: number
          overallProgressPercent: number
          remainingHours: number
          remainingWeeks: number
          steps: Array<{ stepStatus: string; course: { author?: Record<string, unknown> } }>
        }
      }
      assert.equal(res.status, 201)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(json.success, true)
      assert.equal(json.data.is_active, true)
      assert.equal(json.data.id, json.data._id)
      assert.equal(json.data.total_courses, 3)
      assert.equal(json.data.total_estimated_price, 1499000)
      assert.equal(json.data.completedCoursesCount, 0)
      assert.equal(json.data.overallProgressPercent, 0)
      assert.equal(json.data.remainingHours, 40)
      assert.equal(json.data.remainingWeeks, 4)
      assert.equal(json.data.steps[0].stepStatus, 'UP_NEXT')
      assert.equal(json.data.steps[1].stepStatus, 'LOCKED_RECOMMENDED')
      assert.equal('email' in (json.data.steps[0].course.author || {}), false)
      savedPathId1 = json.data.id
    })

    // 14: Saving a second path atomically deactivates the first path
    await record(14, 'POST / replaces previous active path atomically (previous isActive=false)', async () => {
      const res = await fetch(`${baseUrl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          target_goal: 'Lộ trình Fullstack v2',
          preferred_category_names: ['Lập trình web'],
          preferred_topics: ['TypeScript'],
          current_level: 'BEGINNER',
          weekly_hours: 8,
          max_courses: 6
        })
      })
      const json = (await res.json()) as { success: boolean; data: { id: string; target_goal: string } }
      assert.equal(res.status, 201)
      assert.notEqual(json.data.id, savedPathId1)
      assert.equal(json.data.target_goal, 'Lộ trình Fullstack v2')
      savedPathId2 = json.data.id

      const oldPath = await prisma.learningPath.findUnique({ where: { id: savedPathId1 } })
      const newPath = await prisma.learningPath.findUnique({ where: { id: savedPathId2 } })
      assert.equal(oldPath?.isActive, false)
      assert.equal(newPath?.isActive, true)
    })

    // 15: POST / with explicit submitted steps validates against live DB & saves atomically
    await record(15, 'POST / accepts validated submitted steps[], filters destroyed courses, and persists atomically', async () => {
      const res = await fetch(`${baseUrl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          target_goal: 'Lộ trình tùy chỉnh đã chọn',
          current_level: 'BEGINNER',
          weekly_hours: 10,
          strategy_used: 'goal_driven_path',
          steps: [
            {
              course_id: course1Id,
              stage_index: 1,
              stage_label: 'Giai đoạn 1: Nền tảng',
              estimated_hours: 10,
              relevance_score: 0.95,
              explanation: 'Bước 1'
            },
            {
              course_id: destroyedCourseId,
              stage_index: 1,
              stage_label: 'Giai đoạn 1: Nền tảng',
              estimated_hours: 5,
              relevance_score: 0.9,
              explanation: 'Should be stripped'
            },
            {
              course_id: course2Id,
              stage_index: 2,
              stage_label: 'Giai đoạn 2: Thực chiến',
              estimated_hours: 12,
              relevance_score: 0.88,
              explanation: 'Bước 2'
            },
            {
              course_id: course3Id,
              stage_index: 3,
              stage_label: 'Giai đoạn 3: Chuyên sâu',
              estimated_hours: 18,
              relevance_score: 0.84,
              explanation: 'Bước 3'
            }
          ]
        })
      })
      const json = (await res.json()) as {
        success: boolean
        data: { id: string; total_courses: number; steps: Array<{ step_order: number; course_id: string }> }
      }
      assert.equal(res.status, 201)
      assert.equal(json.data.total_courses, 3)
      assert.deepEqual(
        json.data.steps.map((s) => s.step_order),
        [1, 2, 3]
      )
      savedPathId2 = json.data.id
    })

    // 16: GET /me before any enrollments
    await record(16, 'GET /me reflects initial 0% progress with Step 1 UP_NEXT and Step 2+ LOCKED_RECOMMENDED', async () => {
      const res = await fetch(`${baseUrl}/me`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const json = (await res.json()) as {
        success: boolean
        data: {
          path: {
            id: string
            completedCoursesCount: number
            overallProgressPercent: number
            remainingHours: number
            remainingWeeks: number
            steps: Array<{ stepStatus: string; isEnrolled: boolean; isCompleted: boolean; currentProgress: number }>
          }
        }
      }
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(json.data.path.id, savedPathId2)
      assert.equal(json.data.path.completedCoursesCount, 0)
      assert.equal(json.data.path.overallProgressPercent, 0)
      assert.equal(json.data.path.remainingHours, 40)
      assert.equal(json.data.path.remainingWeeks, 4)
      assert.equal(json.data.path.steps[0].stepStatus, 'UP_NEXT')
      assert.equal(json.data.path.steps[1].stepStatus, 'LOCKED_RECOMMENDED')
      assert.equal(json.data.path.steps[2].stepStatus, 'LOCKED_RECOMMENDED')
    })

    // 17: Real-time progress sync: Step 1 IN_PROGRESS (50%)
    await record(17, 'GET /me syncs live IN_PROGRESS enrollment on Step 1 (50% progress, reduced remainingHours)', async () => {
      await prisma.enrollment.create({
        data: {
          userId: learnerAId,
          courseId: course1Id,
          progress: 50,
          status: EEnrollmentStatus.ACTIVE
        }
      })

      const res = await fetch(`${baseUrl}/me`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const json = (await res.json()) as {
        data: {
          path: {
            completedCoursesCount: number
            overallProgressPercent: number
            remainingHours: number
            steps: Array<{
              isEnrolled: boolean
              isCompleted: boolean
              currentProgress: number
              remainingEstimatedHours: number
              stepStatus: string
            }>
          }
        }
      }
      assert.equal(res.status, 200)
      assert.equal(json.data.path.completedCoursesCount, 0)
      assert.equal(json.data.path.overallProgressPercent, 16.7) // 50 / 3
      assert.equal(json.data.path.remainingHours, 35) // 5 + 12 + 18
      assert.equal(json.data.path.steps[0].isEnrolled, true)
      assert.equal(json.data.path.steps[0].isCompleted, false)
      assert.equal(json.data.path.steps[0].currentProgress, 50)
      assert.equal(json.data.path.steps[0].remainingEstimatedHours, 5)
      assert.equal(json.data.path.steps[0].stepStatus, 'IN_PROGRESS')
      assert.equal(json.data.path.steps[1].stepStatus, 'UP_NEXT')
    })

    // 18: Real-time progress sync: Step 1 COMPLETED -> Step 2 becomes UP_NEXT
    await record(
      18,
      'GET /me syncs live completion on Step 1 (completedCoursesCount=1, overallProgressPercent updated, Step 2 UP_NEXT)',
      async () => {
        await prisma.enrollment.update({
          where: { userId_courseId: { userId: learnerAId, courseId: course1Id } },
          data: { progress: 100, status: EEnrollmentStatus.COMPLETED, completedAt: new Date() }
        })

        const res = await fetch(`${baseUrl}/me`, {
          headers: { Authorization: `Bearer ${tokenA}` }
        })
        const json = (await res.json()) as {
          data: {
            path: {
              completedCoursesCount: number
              overallProgressPercent: number
              remainingHours: number
              remainingWeeks: number
              steps: Array<{
                isCompleted: boolean
                currentProgress: number
                remainingEstimatedHours: number
                stepStatus: string
              }>
            }
          }
        }
        assert.equal(res.status, 200)
        assert.equal(json.data.path.completedCoursesCount, 1)
        assert.equal(json.data.path.overallProgressPercent, 33.3) // 100 / 3
        assert.equal(json.data.path.remainingHours, 30) // 0 + 12 + 18
        assert.equal(json.data.path.remainingWeeks, 3) // 30 / 10
        assert.equal(json.data.path.steps[0].isCompleted, true)
        assert.equal(json.data.path.steps[0].currentProgress, 100)
        assert.equal(json.data.path.steps[0].remainingEstimatedHours, 0)
        assert.equal(json.data.path.steps[0].stepStatus, 'COMPLETED')
        assert.equal(json.data.path.steps[1].stepStatus, 'UP_NEXT')
        assert.equal(json.data.path.steps[2].stepStatus, 'LOCKED_RECOMMENDED')
      }
    )

    // 19: Real-time progress sync: Certificate-only completion on Step 2 -> Step 3 becomes UP_NEXT
    await record(19, 'GET /me syncs certificate-only completion on Step 2 (completedCoursesCount=2, Step 3 UP_NEXT)', async () => {
      await prisma.certificate.create({
        data: {
          code: `CERT-REC12-${randomBytes(3).toString('hex')}`,
          userId: learnerAId,
          courseId: course2Id,
          grade: 95.0,
          certificateUrl: 'https://cdn.tmdemy.test/cert2.pdf'
        }
      })

      const res = await fetch(`${baseUrl}/me`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const json = (await res.json()) as {
        data: {
          path: {
            completedCoursesCount: number
            overallProgressPercent: number
            remainingHours: number
            steps: Array<{ isCompleted: boolean; stepStatus: string }>
          }
        }
      }
      assert.equal(res.status, 200)
      assert.equal(json.data.path.completedCoursesCount, 2)
      assert.equal(json.data.path.overallProgressPercent, 66.7)
      assert.equal(json.data.path.remainingHours, 18)
      assert.equal(json.data.path.steps[1].isCompleted, true)
      assert.equal(json.data.path.steps[1].stepStatus, 'COMPLETED')
      assert.equal(json.data.path.steps[2].stepStatus, 'UP_NEXT')
    })

    // 20: DELETE ownership isolation & invalid UUID check
    await record(20, 'DELETE /:pathId enforces strict userId ownership (404 for another user) and UUID format (400)', async () => {
      const resOtherUser = await fetch(`${baseUrl}/${savedPathId2}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenB}` }
      })
      assert.equal(resOtherUser.status, 404)

      const resInvalidUuid = await fetch(`${baseUrl}/not-a-valid-uuid`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      assert.equal(resInvalidUuid.status, 400)

      // Path must still exist in DB
      const stillExists = await prisma.learningPath.findUnique({ where: { id: savedPathId2 } })
      assert(stillExists, 'Learning path must not be deleted by non-owner')
    })

    // 21: DELETE by owner deletes path + items cleanly
    await record(21, 'DELETE /:pathId by owner returns 200, cascade-deletes items, and GET /me returns null', async () => {
      const res = await fetch(`${baseUrl}/${savedPathId2}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const json = (await res.json()) as { success: boolean; data: { deletedPathId: string } }
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(json.success, true)
      assert.equal(json.data.deletedPathId, savedPathId2)

      const remainingItems = await prisma.learningPathItem.count({ where: { learningPathId: savedPathId2 } })
      assert.equal(remainingItems, 0)

      const meRes = await fetch(`${baseUrl}/me`, { headers: { Authorization: `Bearer ${tokenA}` } })
      const meJson = (await meRes.json()) as { data: { path: unknown } }
      assert.equal(meJson.data.path, null)
    })

    // 22: Python 503, 504 timeout, 401 -> 503, 422 -> 400 resilience & zero host/key leakage
    await record(22, 'Python 503/timeout/401/422 errors return standard envelope without leaking host, port, or API key', async () => {
      mockControl.mode = '503'
      const res503 = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      const json503 = (await res503.json()) as { success: boolean; statusCode: number; message: string }
      assert.equal(res503.status, 503)
      assert.equal(json503.success, false)
      assert.equal(json503.statusCode, 503)

      mockControl.mode = 'timeout'
      const res504 = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      const json504 = (await res504.json()) as { success: boolean; statusCode: number; message: string }
      assert.equal(res504.status, 504)
      assert.equal(json504.success, false)
      assert.equal(json504.statusCode, 504)

      mockControl.mode = '401'
      const res401 = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      const json401 = (await res401.json()) as { success: boolean; statusCode: number; message: string }
      assert.equal(res401.status, 503)
      assert.equal(json401.success, false)
      assert.equal(JSON.stringify(json401).includes(TEST_API_KEY), false)

      mockControl.mode = '422'
      const res422 = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ target_goal: 'Fullstack Web' })
      })
      const json422 = (await res422.json()) as { success: boolean; statusCode: number; message: string }
      assert.equal(res422.status, 400)
      assert.equal(json422.success, false)

      // Connection refused check (must never leak 127.0.0.1 or port)
      const unreachableClient = new RecommendationMicroserviceClient(
        { serviceUrl: 'http://127.0.0.1:8999', apiKey: TEST_API_KEY, timeoutMs: 500 },
        async () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:8999')
        }
      )
      const connRes = await generateLearningPathPreviewService(
        learnerAId,
        { target_goal: 'Fullstack Web' },
        { client: unreachableClient }
      )
      const connStr = JSON.stringify(connRes)
      assert.equal(connRes.statusCode, 503)
      assert.equal(connStr.includes('127.0.0.1'), false)
      assert.equal(connStr.includes('8999'), false)
      assert.equal(connStr.includes(TEST_API_KEY), false)
    })

    // 23: GET /context rejects unauthenticated request with 401
    await record(23, 'GET /context rejects unauthenticated request with 401', async () => {
      const res = await fetch(`${baseUrl}/context`)
      assert.equal(res.status, 401)
    })

    // 24: GET /context for cold-start user (learnerB has zero interactions)
    await record(24, 'GET /context for cold-start user returns hasLearningHistory=false & recommendedStartLevel=BEGINNER', async () => {
      const res = await fetch(`${baseUrl}/context`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      })
      const json = (await res.json()) as {
        success: boolean
        data: {
          hasLearningHistory: boolean
          interactionCount: number
          completedCoursesCount: number
          inProgressCoursesCount: number
          highestCompletedLevel: string | null
          recommendedStartLevel: string
          detectionReason: string
          topCategories: string[]
        }
      }
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(json.success, true)
      assert.equal(json.data.hasLearningHistory, false)
      assert.equal(json.data.interactionCount, 0)
      assert.equal(json.data.completedCoursesCount, 0)
      assert.equal(json.data.inProgressCoursesCount, 0)
      assert.equal(json.data.highestCompletedLevel, null)
      assert.equal(json.data.recommendedStartLevel, 'BEGINNER')
      assert.deepEqual(json.data.topCategories, [])
      assert(json.data.detectionReason.includes('Beginner'))
    })

    // 25: GET /context after completing a BEGINNER course -> recommends INTERMEDIATE
    await record(25, 'GET /context detects completed BEGINNER course and recommends INTERMEDIATE start level', async () => {
      // Seed learnerB: completed BEGINNER course1, in-progress INTERMEDIATE course2 (40%), favorited course3
      await prisma.enrollment.createMany({
        data: [
          {
            userId: learnerBId,
            courseId: course1Id,
            progress: 100,
            status: EEnrollmentStatus.COMPLETED,
            completedAt: new Date()
          },
          {
            userId: learnerBId,
            courseId: course2Id,
            progress: 40,
            status: EEnrollmentStatus.ACTIVE
          }
        ]
      })
      await prisma.favoriteCourse.create({
        data: { userId: learnerBId, courseId: course3Id }
      })

      const resB = await fetch(`${baseUrl}/context`, {
        headers: { Authorization: `Bearer ${tokenB}` }
      })
      const jsonB = (await resB.json()) as {
        success: boolean
        data: {
          hasLearningHistory: boolean
          interactionCount: number
          completedCoursesCount: number
          inProgressCoursesCount: number
          highestCompletedLevel: string | null
          recommendedStartLevel: string
          detectionReason: string
          topCategories: string[]
        }
      }
      assert.equal(resB.status, 200)
      assert.equal(resB.headers.get('cache-control'), 'private, no-store')
      assert.equal(jsonB.data.hasLearningHistory, true)
      assert.equal(jsonB.data.interactionCount, 3)
      assert.equal(jsonB.data.completedCoursesCount, 1)
      assert.equal(jsonB.data.inProgressCoursesCount, 1)
      assert.equal(jsonB.data.highestCompletedLevel, 'BEGINNER')
      assert.equal(jsonB.data.recommendedStartLevel, 'INTERMEDIATE')
      assert.deepEqual(jsonB.data.topCategories, ['Lập trình web'])
      assert(jsonB.data.detectionReason.includes('Trung cấp'))

      // Also verify learnerA (completed BEGINNER course1 + INTERMEDIATE course2 via certificate) -> ADVANCED
      const resA = await fetch(`${baseUrl}/context`, {
        headers: { Authorization: `Bearer ${tokenA}` }
      })
      const jsonA = (await resA.json()) as {
        data: { highestCompletedLevel: string | null; recommendedStartLevel: string; completedCoursesCount: number }
      }
      assert.equal(resA.status, 200)
      assert.equal(jsonA.data.completedCoursesCount, 2)
      assert.equal(jsonA.data.highestCompletedLevel, 'INTERMEDIATE')
      assert.equal(jsonA.data.recommendedStartLevel, 'ADVANCED')
    })

    // 26: Omitting current_level in POST /generate automatically uses recommendedStartLevel
    await record(26, 'POST /generate without current_level auto-selects recommendedStartLevel (INTERMEDIATE)', async () => {
      mockControl.mode = 'ok'
      mockControl.lastPayload = null
      const res = await fetch(`${baseUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
        body: JSON.stringify({
          target_goal: 'Nâng cao kỹ năng Fullstack Web',
          weekly_hours: 8
        })
      })
      const json = (await res.json()) as {
        success: boolean
        data: { current_level: string }
      }
      assert.equal(res.status, 200)
      assert.equal(json.success, true)
      assert.equal(mockControl.lastPayload?.current_level, 'INTERMEDIATE')
      assert.equal(json.data.current_level, 'INTERMEDIATE')
    })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await new Promise<void>((resolve) => mockPy.server.close(() => resolve()))
    await prisma.$disconnect()
  }

  const passed = results.filter((r) => r.passed).length
  const failed = results.filter((r) => !r.passed).length
  console.log('\n====================================================================')
  console.log(`REC-12 LEARNING PATH TEST SUMMARY: PASSED ${passed} / ${results.length} | FAILED ${failed}`)
  console.log('====================================================================\n')

  if (failed > 0) {
    process.exit(1)
  }
}

async function runIsolatedOrchestrator(): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required')
  const baseUrl = new URL(process.env.DATABASE_URL)
  const dbName = `tmdemy_rec12_test_${randomBytes(6).toString('hex')}`
  const tempUrl = new URL(baseUrl.toString())
  tempUrl.pathname = `/${dbName}`

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: tempUrl.toString(),
    NODE_ENV: 'test',
    JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'rec12-test-jwt-secret'
  }

  await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`)
  try {
    execSync('npx.cmd --no-install prisma migrate deploy', {
      cwd: process.cwd(),
      env,
      stdio: 'inherit'
    })
    execSync('npx.cmd --no-install tsx scripts/test_rec12_learning_path_suite.ts --worker', {
      cwd: process.cwd(),
      env,
      stdio: 'inherit'
    })
  } finally {
    await prisma
      .$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
      )
      .catch(() => {})
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {})
    await prisma.$disconnect()
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--worker')) {
    await runWorkerSuite()
  } else {
    await runIsolatedOrchestrator()
  }
}

main().catch((err) => {
  console.error('REC-12 Learning Path test suite FAILED:', err)
  process.exitCode = 1
})
