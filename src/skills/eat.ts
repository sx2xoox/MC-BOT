import type { Item } from 'prismarine-item'
import type { Bot } from 'mineflayer'
import { SkillFailed, type Ctx } from '../core/context.ts'
import { EDIBLE, RISKY_FOOD } from '../core/items.ts'
import { equip } from './inventory.ts'
import { smokeNear } from './smoke.ts'

/** 먹을 음식을 고른다. 식중독 위험 음식은 굶기 직전에만. */
export function pickFood(bot: Bot): Item | undefined {
  for (const name of EDIBLE) {
    if (RISKY_FOOD.has(name) && bot.food > 6) continue
    const item = bot.inventory.items().find((i) => i.name === name)
    if (item) return item
  }
}

export async function eat(ctx: Ctx, until = 18) {
  const { bot } = ctx
  let misses = 0
  while (bot.food < until) {
    const food = pickFood(bot)
    if (!food) return
    const before = bot.food
    await equip(ctx, food)
    // 먹는 동안은 걸음이 느려, 드래곤의 연기가 깔렸는데 마저 먹으면 1초에 6씩 깎인다
    let done = false, choking = false
    const meal = ctx.guard(bot.consume(), 4000, `${food.name} 먹기`).finally(() => { done = true })
    const watch = (async () => { while (!done && !choking) { if (smokeNear(bot, bot.entity.position)) { choking = true; bot.deactivateItem(); return } await new Promise((r) => setTimeout(r, 50)) } })()
    await Promise.race([meal, watch])
    if (choking) { meal.catch(() => {}); throw new SkillFailed('연기 때문에 먹기를 그만둠') }
    await meal
    for (let i = 0; i < 20 && bot.food <= before; i++) await ctx.sleep(50) // 허기 갱신 패킷 대기
    // 연달아 먹으면 이전 식사의 완료 신호를 받아 헛먹는 경우가 있어 몇 번은 다시 시도한다
    if (bot.food <= before) { if (++misses >= 3) throw new SkillFailed('먹기 실패'); continue }
    misses = 0
    ctx.log.event('eat', { item: food.name, food: bot.food, health: Math.round(bot.health) }, `${food.name} (허기 ${before}→${bot.food})`)
  }
}
