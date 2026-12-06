import { prisma } from '../src/config/prisma'

async function check() {
  try {
    const versionRes = await prisma.$queryRawUnsafe('SELECT version()')
    console.log('PostgreSQL version:', versionRes)

    const availRes = await prisma.$queryRawUnsafe(`
      SELECT name, default_version, installed_version
      FROM pg_available_extensions
      WHERE name = 'vector'
    `)
    console.log('Available vector extension:', availRes)

    const installedRes = await prisma.$queryRawUnsafe(`
      SELECT extname, extversion
      FROM pg_extension
      WHERE extname = 'vector'
    `)
    console.log('Installed vector extension:', installedRes)

    const userRes = await prisma.$queryRawUnsafe('SELECT current_user, current_database()')
    console.log('Current user and db:', userRes)

    // Check all extensions matching 'vec%'
    const vecLikeRes = await prisma.$queryRawUnsafe(`
      SELECT name, default_version, installed_version
      FROM pg_available_extensions
      WHERE name LIKE '%vec%'
    `)
    console.log('Extensions matching %vec%:', vecLikeRes)

    // Check if CREATE EXTENSION vector is possible (inside a transaction that we roll back or in a try/catch)
    try {
      await prisma.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS vector;')
      console.log('Successfully created extension vector!')
    } catch (createErr: any) {
      console.log('CREATE EXTENSION vector error:', createErr.message)
    }
  } catch (err) {
    console.error('Error during check:', err)
  } finally {
    await prisma.$disconnect()
  }
}

check()
