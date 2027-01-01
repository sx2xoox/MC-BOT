import type { Bot } from 'mineflayer'
import { attempt, type Ctx } from '../core/context.ts'
import { stoneCount, woodUnits } from '../core/planner.ts'
import { craft, reclaimStations } from './craft.ts'
import { count, dropJunk, snapshot, usesLeft, WORN_OUT } from './inventory.ts'
import { collect, findBlocks } from './gather.ts'
import { dimensionOf, openings } from './world.ts'

/** 바위를 헤쳐 갈 곡괭이가 남아 있는가. 네더에서는 아껴 둘 데가 없으니 철·다이아 곡괭이도 친다 */
export const hasPick = (bot: Bot) => bot.inventory.items().some((i) => /^(stone|iron|diamond)_pickaxe$/.test(i.name) && usesLeft(i) > WORN_OUT)

/** 쓸 만한 검이 남아 있는가. 검이 닳아 없어지면 맨손이나 다름없어 엔더맨 하나에 마흔 번을 때려야 한다 */
export const hasBlade = (bot: Bot) => bot.inventory.items().some((i) => /^(stone|iron|diamond)_sword$/.test(i.name) && usesLeft(i) > WORN_OUT)

/** 네더에서 검이 떨어졌으면 그 자리에서 새로 만든다 */
export async function stockBlades(ctx: Ctx) {
  const { bot } = ctx
  if (hasBlade(bot) || Date.now() < bladesRetryAt) return
  bladesRetryAt = Date.now() + 20_000
  if (count(bot, 'diamond') >= 2 && await attempt(craft(ctx, 'diamond_sword'))) return reclaimStations(ctx)
  if (count(bot, 'iron_ingot') >= 2 && await attempt(craft(ctx, 'iron_sword'))) return reclaimStations(ctx)
  for (let i = 0; i < 2; i++) if (!(await attempt(craft(ctx, 'stone_sword')))) break
  await reclaimStations(ctx)
}
let bladesRetryAt = 0

export async function stockPicks(ctx: Ctx) {
  const { bot } = ctx
  // 네더 허공에서 작업대를 펴면 떨어뜨린다
  if ((dimensionOf(bot) === 'the_nether' && openings(bot).length >= 6) || Date.now() < picksRetryAt) return
  await dropJunk(ctx)
  await stockStems(ctx)
  await stockBlades(ctx)
  if (hasPick(bot)) return
  const s = snapshot(bot)
  const n = Math.min(3, Math.floor(stoneCount(s) / 3), woodUnits(s) - (s.items.crafting_table ? 0 : 4))
  if (n <= 0) return
  picksRetryAt = Date.now() + 60_000
  // 다이아 곡괭이 하나가 돌 곡괭이 열두 개만큼 간다
  if (count(bot, 'diamond') >= 3 && await attempt(craft(ctx, 'diamond_pickaxe'))) { await reclaimStations(ctx); return }
  for (let i = 0; i < n; i++) if (!(await attempt(craft(ctx, 'stone_pickaxe')))) break
  await reclaimStations(ctx)
}
let picksRetryAt = 0

/** 네더에서 나무가 떨어져 가면 숲의 줄기를 몇 개 캔다. 자루가 없으면 바위가 아무리 많아도 곡괭이도 검도 못 만든다 */
const STEMS = 4
async function stockStems(ctx: Ctx) {
  const { bot } = ctx
  if (dimensionOf(bot) !== 'the_nether' || woodUnits(snapshot(bot)) >= 6 || Date.now() < stemsRetryAt) return
  for (let i = 0; i < STEMS; i++) {
    const stem = findBlocks(ctx, ['warped_stem', 'crimson_stem'], 32, (p) => p.y <= bot.entity.position.y + 3 && !ctx.memory.dangerous(p))[0]
    if (!stem || !(await attempt(collect(ctx, stem)))) break
  }
  stemsRetryAt = Date.now() + 60_000
}
let stemsRetryAt = 0
