import mineflayer, { type Bot } from 'mineflayer'
import pathfinderPkg from 'mineflayer-pathfinder'
import collectBlockPkg from 'mineflayer-collectblock'
import type { Config } from './config.ts'
import { useServerClicks } from './skills/clicks.ts'
import { adaptRegistry } from './core/compat.ts'
import { Ctx, type Memory, type Stats } from './core/context.ts'
import { Engine } from './core/engine.ts'
import { fixCollisions } from './core/physicsFix.ts'
import { createGoalRunner } from './core/goalRunner.ts'
import { createInterrupts } from './interrupts/index.ts'
import { findLavaPool, findWater } from './skills/bucket.ts'
import { attachChat, statusLines } from './ops/chat.ts'
import type { RunLogger } from './ops/logger.ts'
import { attachTracker } from './ops/tracker.ts'
import { fixPickaxeBlocks } from './skills/blocks.ts'
import { setRoute, snapshot } from './skills/inventory.ts'
import { beatOutFires } from './skills/embers.ts'
import { attachBlockLanding, attachWaterLanding } from './skills/landing.ts'
import { attachAssailants } from './skills/combat.ts'
import { attachEdgeGuard, attachPathWatchdog, createMovements } from './skills/move.ts'

fixCollisions()

export interface Session { done: Promise<{ reason: string; spawned: boolean }>; stop(reason: string): void }

/** 서버에 한 번 접속해 끊길 때까지 실행한다. 재접속은 index.ts가 맡는다. */
export function startSession(config: Config, log: RunLogger, memory: Memory, stats: Stats): Session {
  const bot: Bot = mineflayer.createBot({
    host: config.host, port: config.port, username: config.username, auth: config.auth,
    // 로그인 토큰은 저장소에 올라가지 않는 폴더에 둔다. 한 번 로그인하면 다음부터는 묻지 않는다
    profilesFolder: '.auth',
    onMsaCode: ({ verification_uri, user_code }) => {
      console.log(`\n[봇 계정 로그인] 브라우저에서 ${verification_uri} 을 열고 코드 ${user_code} 를 입력하세요.`)
      console.log('내 계정이 아니라 봇 전용 마인크래프트 계정으로 로그인해야 합니다.\n')
    },
    version: config.version as string, checkTimeoutInterval: 60_000,
  })
  setRoute(bot, config.route)
  bot.once('inject_allowed', () => { fixPickaxeBlocks(bot.registry); adaptRegistry(bot.registry as never) })
  bot.once('login', () => useServerClicks(bot))
  bot.loadPlugin(pathfinderPkg.pathfinder)
  bot.loadPlugin(collectBlockPkg.plugin)
  let engine: Engine | null = null
  let spawned = false
  let ended = false
  let reason = '연결 종료'

  const stop = (why: string) => {
    reason = why
    engine?.stop(why)
    // 종료 직전 채팅·정지 패킷이 나갈 시간을 준다
    setTimeout(() => bot.quit(why), 300)
  }

  const play = async () => {
    spawned = true
    log.startClock()
    // 주변 청크 하나가 늦게 와도 예외가 나므로, 늦은 청크는 기다리지 않고 시작한다
    await bot.waitForChunksToLoad().catch((err: Error) => log.event('warn', { error: err.message }))
    if (ended) return
    // collectblock 기본 설정은 물·용암 유출 방지를 꺼 버리므로 우리 Movements를 그대로 쓰게 한다
    ;(bot.collectBlock as { movements?: unknown }).movements = undefined
    const ctx = new Ctx(bot, config, log, memory, stats, createMovements(bot))
    engine = new Engine(ctx, createInterrupts(), createGoalRunner())
    attachTracker(ctx, (why) => engine!.abort(why))
    attachChat(ctx, engine, stop)
    log.event('spawn', { version: bot.version, pos: bot.entity.position.floored() }, `접속 완료 (${bot.version}) @ ${bot.entity.position.floored()}`)
    let lastSpot = ''
    const heartbeat = setInterval(() => {
      const water = findWater(ctx)
      if (water && bot.health > 0) memory.noteWater(water)
      const lava = findLavaPool(ctx)
      if (lava && bot.health > 0) memory.noteLava(lava)
      const spot = String(bot.entity.position.floored())
      if (process.env.DEBUG_BOT && spot === lastSpot) console.debug(`  · 30초째 제자리: ${ctx.waitingAt.split('\n').slice(2, 9).map((l) => l.trim().replace(/^at (async )?|file:.*\/src\/|[()]/g, '')).join(' ← ')}`)
      lastSpot = spot
      const items = snapshot(bot).items
      const [now, have] = statusLines(ctx, engine!)
      log.event('status', { hp: bot.health, food: bot.food, pos: bot.entity.position.floored(), task: engine!.currentName, items }, `${now} | ${have}`)
    }, 30_000)
    const stopWatchdog = attachPathWatchdog(bot)
    const stopEdgeGuard = attachEdgeGuard(bot)
    const stopAssailants = attachAssailants(bot)
    const stopLanding = attachWaterLanding(bot, (fell, on) => log.event('landing', { fell, on, pos: bot.entity.position.floored() }, `${Math.round(fell)}칸 낙하를 물로 받음 (${on})`))
    const stopEmbers = beatOutFires(bot)
    const stopCatch = attachBlockLanding(bot, (fell) => log.event('landing', { fell, pos: bot.entity.position.floored() }, `${Math.round(fell)}칸 떨어지다 블록을 놓아 받음`))
    await engine.run().finally(() => { clearInterval(heartbeat); stopWatchdog(); stopEdgeGuard(); stopAssailants(); stopLanding(); stopCatch(); stopEmbers() })
  }
  bot.once('spawn', () => {
    play().catch((err: Error) => {
      log.event('error', { error: err.message, stack: err.stack }, `세션 오류: ${err.message}`)
      reason = err.message
      bot.end()
    })
  })
  bot.on('error', (err) => log.event('error', { error: err.message }, err.message))
  bot.on('kicked', (why) => {
    const text = typeof why === 'string' ? why : JSON.stringify(why)
    reason = text.includes('unverified_username')
      ? '서버가 정품 인증(online-mode=true)을 요구합니다. 봇 전용 정품 계정으로 .env에 MC_AUTH=microsoft를 설정하거나, 서버를 online-mode=false로 바꾸세요.'
      : text.includes('duplicate_login') ? '같은 계정이 다른 곳에서 접속했습니다. 봇에는 내 계정과 다른 계정이 필요합니다.' : `추방: ${text}`
  })

  const done = new Promise<{ reason: string; spawned: boolean }>((resolve) => {
    bot.once('end', (why) => {
      ended = true
      engine?.stop('연결 종료')
      resolve({ reason: reason === '연결 종료' ? why : reason, spawned })
    })
  })
  return { done, stop }
}
