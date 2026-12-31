import type { Bot } from 'mineflayer'
import { bump, type Ctx } from '../core/context.ts'
import { diamondToolsReady, gearComplete, gearWorn, missingDiamond, type Snapshot } from '../core/planner.ts'
import { attacked, isHostile } from '../skills/combat.ts'
import type { Records } from './logger.ts'
import { snapshot } from '../skills/inventory.ts'
import { isNight } from '../skills/world.ts'

const GEAR_MILESTONES: [keyof Records, string, (s: Snapshot) => boolean][] = [
  ['fullIronMs', '철 풀셋 달성', (s) => gearComplete(s) && gearWorn(s)],
  ['diamondToolsMs', '다이아 도구 달성', diamondToolsReady],
  ['diamondSetMs', '다이아 풀셋 달성', (s) => missingDiamond(s).length === 0],
]

/** 채굴·처치·사망·밤 생존을 관측해 통계와 로그에 남긴다. 봇의 행동에는 관여하지 않는다. */
export function attachTracker(ctx: Ctx, onDeath: (cause: string) => void) {
  const { bot, log, stats, memory } = ctx
  wrapDig(ctx)
  const initial = snapshot(bot)
  memory.fromScratch ??= Object.keys(initial.items).length === 0
  for (const [key, , reached] of GEAR_MILESTONES) if (reached(initial)) memory.milestones.add(key)
  const achieve = (key: keyof Records, label: string) => {
    if (memory.milestones.has(key)) return
    memory.milestones.add(key)
    log.record(key, label, memory.fromScratch === true)
    log.event('summary', { ...stats }, JSON.stringify(stats))
    bot.chat(`${label}!`)
  }

  bot.on('entityDead', (e) => {
    const hit = attacked.get(e.id)
    if (!hit || Date.now() - hit > 8000) return
    attacked.delete(e.id)
    bump(stats.kills, e.name ?? 'unknown')
    log.event('kill', { mob: e.name, total: stats.kills[e.name ?? 'unknown'] }, `${e.name} 처치`)
  })

  let hp = bot.health
  bot.on('health', () => {
    if (bot.health < hp - 0.5) {
      const p = bot.entity.position.floored()
      const near = Object.values(bot.entities).filter((e) => isHostile(e) && e.position.distanceTo(bot.entity.position) < 16)
        .map((e) => `${e.name}(${Math.round(e.position.distanceTo(bot.entity.position))})`)
      const blocks = [bot.blockAt(p)?.name, bot.blockAt(p.offset(0, 1, 0))?.name]
      log.event('damage', { hp: bot.health, lost: hp - bot.health, pos: p, near, blocks, oxygen: bot.oxygenLevel },
        `-${(hp - bot.health).toFixed(1)} → HP ${bot.health.toFixed(1)} @ ${p} [${blocks}] 산소 ${bot.oxygenLevel ?? '-'} 근처: ${near.join(' ') || '없음'}`)
    }
    hp = bot.health
  })

  let deathMessage = { text: '', at: 0 }
  bot.on('message', (msg) => {
    const key = (msg.json as { translate?: string } | undefined)?.translate ?? ''
    if (key.startsWith('death.') || (msg.toString().startsWith(`${bot.username} `) && bot.health <= 0)) {
      if (msg.toString().includes(bot.username)) deathMessage = { text: msg.toString(), at: Date.now() }
    }
  })
  bot.on('death', () => {
    const diedAt = Date.now()
    const pos = bot.entity.position.floored()
    const items = snapshot(bot).items
    stats.deaths++
    nightDeathless = false
    memory.onDeath()
    onDeath('사망')
    // 사망 메시지는 death 이벤트 직후에 도착할 수 있다
    setTimeout(() => {
      const cause = Math.abs(deathMessage.at - diedAt) < 3000 ? deathMessage.text : '원인 불명'
      log.event('death', { cause, pos, count: stats.deaths, lost: items }, `${cause} @ ${pos}`)
    }, 600)
  })

  let wasNight = isNight(bot)
  let nightDeathless = true
  bot.on('time', () => {
    const now = isNight(bot)
    if (now && !wasNight) { nightDeathless = true; log.event('night', { state: 'start' }, '밤 시작') }
    if (!now && wasNight && nightDeathless && bot.health > 0) {
      // 1단계 클리어 조건은 철 장비를 갖춘 상태로 넘긴 밤만 센다
      const geared = gearComplete(snapshot(bot))
      if (geared) memory.nightsSurvived++
      log.event('night', { state: 'survived', geared }, '밤 생존')
      if (geared) achieve('stage1ClearMs', '1단계 클리어')
    }
    wasNight = now
  })

  bot.inventory.on('updateSlot', () => {
    if (GEAR_MILESTONES.every(([key]) => memory.milestones.has(key))) return
    const s = snapshot(bot)
    for (const [key, label, reached] of GEAR_MILESTONES) if (reached(s)) achieve(key, label)
  })
}

/** collectblock·pathfinder가 캐는 블록까지 전부 거치도록 bot.dig를 감싼다. */
function wrapDig(ctx: Ctx) {
  const { bot, stats, log } = ctx
  const original = bot.dig.bind(bot) as (...args: unknown[]) => Promise<void>
  bot.dig = (async (...args: unknown[]) => {
    const name = (args[0] as { name?: string } | null)?.name ?? 'unknown'
    // 착지 직전에 캐기 시작하면 공중 채굴로 계산돼 5배 오래 걸린다
    for (let i = 0; i < 10 && !bot.entity.onGround && !bot.entity.isInWater; i++) await bot.waitForTicks(1)
    await original(...args)
    ctx.progress()
    bump(stats.mined, name)
    if (/_ore$/.test(name)) log.event('mine', { block: name, total: stats.mined[name] }, `${name} (누적 ${stats.mined[name]})`)
  }) as Bot['dig']
}
