import 'dotenv/config'
import type { Route } from './core/planner.ts'

export interface Config {
  host: string
  port: number
  username: string
  /** microsoft면 정품 인증(online-mode=true) 서버에 봇 전용 계정으로 접속한다. */
  auth: 'offline' | 'microsoft'
  /** false면 mineflayer가 서버 버전을 자동 감지한다. */
  version: string | false
  owners: string[]
  route: Route
  mineHiddenOres: boolean
  logDir: string
  /** 월드 시드를 알려 주면 마을과 네더 요새 쪽으로 곧장 간다. 시드를 고르고 하는 판이라 기록도 따로 친다 */
  seed: bigint | null
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.MC_PORT || 25565)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`MC_PORT 값이 잘못됨: ${env.MC_PORT}`)
  const username = env.MC_USERNAME || 'SurvivorBot'
  const auth = env.MC_AUTH?.trim() || 'offline'
  if (auth !== 'offline' && auth !== 'microsoft') throw new Error(`MC_AUTH는 offline 또는 microsoft여야 함: ${auth}`)
  const route = env.ROUTE?.trim() || 'survival'
  if (route !== 'survival' && route !== 'speedrun') throw new Error(`ROUTE는 survival 또는 speedrun이어야 함: ${route}`)
  if (!/^\w{3,16}$/.test(username)) throw new Error(`MC_USERNAME은 영문/숫자/_ 3~16자여야 함: ${username}`)
  const seed = env.WORLD_SEED?.trim()
  if (seed && !/^-?\d{1,20}$/.test(seed)) throw new Error(`WORLD_SEED는 숫자여야 함: ${seed}`)
  return {
    host: env.MC_HOST || '127.0.0.1',
    port,
    username,
    auth,
    version: env.MC_VERSION?.trim() || false,
    owners: (env.OWNER_NAME ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    route,
    mineHiddenOres: env.MINE_HIDDEN_ORES === 'true',
    logDir: env.LOG_DIR || 'logs',
    seed: seed ? BigInt(seed) : null,
  }
}
