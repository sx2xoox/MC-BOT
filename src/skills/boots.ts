import { attempt, type Ctx } from '../core/context.ts'
import { IRON_TIER } from '../core/items.ts'
import { bestTool } from '../core/planner.ts'
import { gilded } from './combat.ts'
import { craft } from './craft.ts'
import { count, equip, find, snapshot } from './inventory.ts'
import { smelt } from './smelt.ts'

const BOOTS_GOLD = 4
const goldCount = (ctx: Ctx) => count(ctx.bot, 'raw_gold') + count(ctx.bot, 'gold_ingot')

/** 금을 걸치지 않고 네더에 들어가면 피글린 떼가 30초 만에 죽인다. 다이아를 찾는 길에 장화 한 켤레 몫의 금을 챙긴다 */
export const wantsGold = (ctx: Ctx) => {
  const s = snapshot(ctx.bot)
  return !!s.barter && s.route === 'speedrun' && !gilded(ctx.bot) && !find(ctx.bot, 'golden_boots') && goldCount(ctx) < BOOTS_GOLD && bestTool(s, 'pickaxe') >= IRON_TIER
}

/** 금이 모였으면 장화를 만들어 둔다. 작업대는 부른 쪽이 거둔다 */
export async function makeGoldBoots(ctx: Ctx) {
  const { bot } = ctx
  if (!snapshot(bot).barter || gilded(bot) || find(bot, 'golden_boots') || goldCount(ctx) < BOOTS_GOLD) return
  await attempt((async () => {
    if (count(bot, 'gold_ingot') < BOOTS_GOLD) await smelt(ctx, 'raw_gold', BOOTS_GOLD - count(bot, 'gold_ingot'))
    await craft(ctx, 'golden_boots')
  })())
}

export async function wearGoldBoots(ctx: Ctx) {
  const boots = find(ctx.bot, 'golden_boots')
  if (boots && !gilded(ctx.bot)) await attempt(equip(ctx, boots, 'feet'))
}
