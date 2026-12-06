import { execSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import dotenv from 'dotenv'

dotenv.config()

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  console.error('DATABASE_URL is not defined in environment.')
  process.exit(1)
}

try {
  const url = new URL(databaseUrl)
  const user = url.username
  const password = decodeURIComponent(url.password)
  const host = url.hostname
  const port = url.port || '5432'
  const database = url.pathname.replace(/^\//, '')

  const backupDir = path.resolve(process.cwd(), 'backups')
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true })
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupFile = path.join(backupDir, `tmdemy_backup_${timestamp}.sql`)

  const pgDumpPath = 'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe'

  console.log(`Starting backup of database '${database}' from ${host}:${port} (user: ${user})...`)

  execSync(`"${pgDumpPath}" -h ${host} -p ${port} -U ${user} -F p -b -v -f "${backupFile}" ${database}`, {
    env: {
      ...process.env,
      PGPASSWORD: password
    },
    stdio: 'inherit'
  })

  const stats = fs.statSync(backupFile)
  console.log(`\n Backup completed successfully!`)
  console.log(`File: ${backupFile}`)
  console.log(`Size: ${(stats.size / 1024).toFixed(2)} KB`)
} catch (error: any) {
  console.error('\n Backup failed:', error.message)
  process.exit(1)
}

