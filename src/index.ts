import { startSession, type Session } from './bot.ts'
import { loadConfig } from './config.ts'
import { Memory, newStats } from './core/context.ts'
import { RunLogger } from './ops/logger.ts'

const config = loadConfig()
const log = new RunLogger(config.logDir)
const memory = new Memory()
const stats = newStats()
log.event('run_start', { host: config.host, port: config.port, version: config.version || 'auto' },
  `${config.host}:${config.port} 접속 시도 (로그: ${log.file})`)
if (!config.owners.length) console.warn('OWNER_NAME이 비어 있어 채팅 명령이 비활성화됩니다.')

let stopping = false
let session: Session | null = null
const shutdown = (why: string) => {
  if (stopping) process.exit(1) // 두 번째 Ctrl+C는 즉시 종료
  stopping = true
  session?.stop(why)
  setTimeout(() => process.exit(0), 3000).unref()
}
process.on('SIGINT', () => shutdown('Ctrl+C'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

let backoff = 2000
while (!stopping) {
  session = startSession(config, log, memory, stats)
  const { reason, spawned } = await session.done
  log.event('disconnect', { reason }, reason)
  if (stopping || reason === '채팅 명령') break
  if (spawned) backoff = reason === 'rejoin' ? 300 : 2000
  console.log(`${backoff / 1000}초 후 재접속…`)
  await new Promise((r) => setTimeout(r, backoff))
  backoff = Math.min(Math.max(1000, backoff) * 2, 60_000)
}
log.event('run_end', { ...stats }, JSON.stringify(stats))
process.exit(0)
