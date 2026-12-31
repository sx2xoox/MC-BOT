import type { Bot } from 'mineflayer'
import type { Interrupt } from '../core/engine.ts'
import { attempt } from '../core/context.ts'
import { sealSelf } from '../skills/blocks.ts'
import { canHeal, defend, lowHp, threats } from '../skills/combat.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { fleeFrom } from '../skills/move.ts'
import { holding } from '../skills/post.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { DIRS } from '../skills/world.ts'
import { fillerCount } from '../skills/inventory.ts'

const WARDEN_RANGE = 26
let wardenRetryAt = 0

/** 워든의 음파는 벽과 방패를 뚫고 한 번에 10을 깎는다. 막지도 싸우지도 말고 사거리(15칸) 밖으로 달아난다. */
export const warden: Interrupt = {
  name: '워든 회피',
  priority: 97,
  should: ({ bot }) => Date.now() > wardenRetryAt && !!nearestWarden(bot),
  async run(ctx) {
    const { bot, memory } = ctx
    const foe = nearestWarden(bot)
    if (!foe) return
    wardenRetryAt = Date.now() + 3000 // 길이 막혀도 다른 대응이 멈추지 않게
    memory.markDanger(bot.entity.position)
    memory.markDanger(foe.position)
    ctx.log.event('warden', { pos: foe.position.floored() }, `워든 발견 (${Math.round(foe.position.distanceTo(bot.entity.position))}칸), 달아남`)
    if (!(await fleeFrom(ctx, foe, 40, 15_000))) {
      const away = bot.entity.position.minus(foe.position)
      memory.mineHeading = DIRS.reduce((best, d, i) => (d.dot(away) > DIRS[best].dot(away) ? i : best), 0)
      await tunnelAlong(ctx, 24, () => 0, () => !nearestWarden(bot))
    }
  },
}
const nearestWarden = (bot: Bot) => bot.nearestEntity((e) => e.name === 'warden' && e.position.distanceTo(bot.entity.position) < WARDEN_RANGE)

export const threat: Interrupt = {
  name: '적 대응',
  priority: 80,
  // 벽감에서 블레이즈를 상대하는 동안은 목표 쪽이 싸움을 맡는다
  should: ({ bot, memory }) => { const list = threats(bot); return list.length > 0 && !(holding(bot, memory.post) && list.every((e) => e.name === 'blaze')) },
  run: defend,
}

/** 체력이 낮으면 가능한 한 몸을 숨기고 자연 회복을 기다린다. 회복 수단이 없으면 발동하지 않는다. */
export const recover: Interrupt = {
  name: '체력 회복',
  priority: 70,
  should: ({ bot }) => bot.health <= lowHp(bot) && canHeal(bot),
  async run(ctx) {
    const { bot } = ctx
    if (fillerCount(bot) >= 4) await attempt(sealSelf(ctx))
    while (bot.health < 15 && canHeal(bot)) {
      if (bot.food < 18) await eat(ctx, 20)
      ctx.progress()
      await ctx.sleep(400)
    }
  },
}

export const hunger: Interrupt = {
  name: '식사',
  priority: 60,
  // 허기 18 미만이면 자연 회복이 멈추므로, 다쳤을 때는 더 일찍 먹는다
  should: ({ bot }) => (bot.food <= 14 || (bot.health <= 14 && bot.food < 18)) && !!pickFood(bot),
  run: (ctx) => eat(ctx, 18),
}
