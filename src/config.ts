import 'dotenv/config'

export interface Config {
  host: string
  port: number
  username: string
  /** false면 mineflayer가 서버 버전을 자동 감지한다. */
  version: string | false
  owners: string[]
  mineHiddenOres: boolean
  logDir: string
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.MC_PORT || 25565)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`MC_PORT 값이 잘못됨: ${env.MC_PORT}`)
  const username = env.MC_USERNAME || 'SurvivorBot'
  if (!/^\w{3,16}$/.test(username)) throw new Error(`MC_USERNAME은 영문/숫자/_ 3~16자여야 함: ${username}`)
  return {
    host: env.MC_HOST || '127.0.0.1',
    port,
    username,
    version: env.MC_VERSION?.trim() || false,
    owners: (env.OWNER_NAME ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    mineHiddenOres: env.MINE_HIDDEN_ORES === 'true',
    logDir: env.LOG_DIR || 'logs',
  }
}
