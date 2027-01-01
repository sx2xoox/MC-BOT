import type { Bot } from 'mineflayer'
import { attempt, type Ctx } from '../core/context.ts'
import { stoneCount, woodUnits } from '../core/planner.ts'
import { craft, reclaimStations } from './craft.ts'
import { count, dropJunk, snapshot, usesLeft, WORN_OUT } from './inventory.ts'
import { dimensionOf, openings } from './world.ts'

/** 바위를 헤쳐 갈 곡괭이가 남아 있는가. 네더에서는 아껴 둘 데가 없으니 철·다이아 곡괭이도 친다 */
export const hasPick = (bot: Bot) => bot.inventory.items().some((i) => /^(stone|iron|diamond)_pickaxe$/.test(i.name) && usesLeft(i) > WORN_OUT)

export async function stockPicks(ctx: Ctx) {
  const { bot } = ctx
  // 네더 허공에서 작업대를 펴면 떨어뜨린다
  if ((dimensionOf(bot) === 'the_nether' && openings(bot).length >= 6) || Date.now() < picksRetryAt) return
  await dropJunk(ctx)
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
