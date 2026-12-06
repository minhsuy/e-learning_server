import { prisma } from '../src/config/prisma'

async function preflight() {
  try {
    console.log('--- 1. ACTIVE DATABASE CONNECTION ---')
    const dbInfo = await prisma.$queryRawUnsafe<any[]>('SELECT current_database(), current_user, inet_server_addr(), inet_server_port()')
    console.log('Database connection info:', dbInfo[0])

    console.log('\n--- 2. POSTGRESQL VERSION ---')
    const versionInfo = await prisma.$queryRawUnsafe<any[]>('SELECT version()')
    console.log('Version:', versionInfo[0].version)

    console.log('\n--- 3. PGVECTOR EXTENSION AVAILABILITY ---')
    const available = await prisma.$queryRawUnsafe<any[]>(`
      SELECT name, default_version, installed_version, comment
      FROM pg_available_extensions
      WHERE name = 'vector'
    `)
    console.log('pg_available_extensions for vector:', available)

    const installed = await prisma.$queryRawUnsafe<any[]>(`
      SELECT extname, extversion
      FROM pg_extension
      WHERE extname = 'vector'
    `)
    console.log('pg_extension for vector:', installed)

    console.log('\n--- 4. PRISMA MIGRATION HISTORY ---')
    const migrations = await prisma.$queryRawUnsafe<any[]>(`
      SELECT id, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count
      FROM _prisma_migrations
      ORDER BY started_at ASC
    `)
    console.table(migrations.map(m => ({
      name: m.migration_name,
      finished: m.finished_at ? 'YES' : 'FAILED/RUNNING',
      rolledBack: m.rolled_back_at ? 'YES' : 'NO',
      steps: m.applied_steps_count
    })))

    console.log('\n--- 5. CHECK AI TUTOR TABLES IN DB ---')
    const tables = await prisma.$queryRawUnsafe<any[]>(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('lesson_chunks', 'ai_tutor_index_states', 'ai_tutor_sessions', 'ai_tutor_messages')
    `)
    console.log('Existing AI Tutor tables in DB:', tables.map(t => t.table_name))

  } catch (err: any) {
    console.error('Preflight error:', err.message)
  } finally {
    await prisma.$disconnect()
  }
}

preflight()

