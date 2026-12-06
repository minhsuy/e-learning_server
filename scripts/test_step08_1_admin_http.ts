import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { createApp } from '../src/app'
import { prisma } from '../src/config/prisma'

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(db.pathname))
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert.notEqual(process.env.NODE_ENV, 'production')
  const server = http.createServer(createApp())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        'cmd.exe',
        ['/d', '/s', '/c', 'npx.cmd --no-install tsx scripts/test_admin_improvements_suite.ts'],
        {
          windowsHide: true,
          env: { ...process.env, TEST_BASE_URL: `http://127.0.0.1:${address.port}` },
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
      let failedAssertion = false
      child.stdout.on('data', (data: Buffer) => {
        if (/\[FAIL\]/.test(data.toString())) failedAssertion = true
        process.stdout.write(data)
      })
      child.stderr.on('data', (data: Buffer) => {
        if (/\[FAIL\]/.test(data.toString())) failedAssertion = true
        process.stderr.write(data)
      })
      child.on('error', reject)
      child.on('exit', (value) => resolve(failedAssertion ? 1 : value))
    })
    assert.equal(code, 0)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}
main()
  .catch(() => {
    console.error('Isolated Admin regression failed')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
