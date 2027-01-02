import type { Ctx } from '../core/context.ts'
import type { Engine } from '../core/engine.ts'
import { SkillFailed } from '../core/context.ts'
import { coalCount, cookedCount, diamondsNeeded, ironCount, ironNeeded, nextStage, woodUnits } from '../core/planner.ts'
import { snapshot } from '../skills/inventory.ts'
import { goals, goTo } from '../skills/move.ts'
import { formatMs } from './logger.ts'

export function statusLines(ctx: Ctx, engine: Engine): string[] {
  const { bot, memory, stats, log } = ctx
  const s = snapshot(bot)
  const p = bot.entity.position.floored()
  return [
    `[${nextStage(s, memory, memory.deferredStages())}] ${engine.currentName} | HP ${Math.round(bot.health)} 허기 ${bot.food} | ${p.x} ${p.y} ${p.z}`,
    `나무 ${woodUnits(s)}판자 | 구운고기 ${cookedCount(s)} | 석탄 ${coalCount(s)} | 철 ${ironCount(s)}/${ironNeeded(s)} | 다이아 ${s.items.diamond ?? 0}/${diamondsNeeded(s)} | 사망 ${stats.deaths} | ${formatMs(log.elapsed)}`,
  ]
}

/** 화이트리스트(OWNER_NAME) 전용 채팅 명령 */
export function attachChat(ctx: Ctx, engine: Engine, stop: (reason: string) => void) {
  const { bot, config, log } = ctx
  const owners = new Set(config.owners.map((n) => n.toLowerCase()))
  const commands: Record<string, (user: string) => void> = {
    '!status': () => statusLines(ctx, engine).forEach((l) => bot.chat(l)),
    '!pause': () => { engine.pause(); bot.chat('일시정지 (생존 행동은 유지)') },
    '!resume': () => { engine.resume(); bot.chat('재개') },
    '!stop': () => { bot.chat('종료합니다'); stop(`채팅 명령`) },
    '!come': (user) => {
      const player = bot.players[user]?.entity
      if (!player) { bot.chat(`${user} 님이 너무 멀어서 안 보여요`); return }
      bot.chat('갑니다')
      engine.request({
        name: `!come ${user}`,
        run: async (c) => {
          const target = bot.players[user]?.entity
          if (!target) throw new SkillFailed('플레이어가 시야에서 사라짐')
          await goTo(c, new goals.GoalNear(target.position.x, target.position.y, target.position.z, 2), 240_000) // 지하에서 지상까지 파고 올라올 수 있다
          bot.chat('도착')
        },
      })
    },
  }
  bot.on('chat', (user, message) => {
    const command = message.trim().split(/\s+/)[0].toLowerCase()
    if (user === bot.username || !owners.has(user.toLowerCase()) || !commands[command]) return
    log.event('command', { user, command }, `${user}: ${command}`)
    commands[command](user)
  })
}
