import type { Bot } from 'mineflayer'
import { attempt, type Ctx } from '../core/context.ts'
import { stoneCount, woodUnits } from '../core/planner.ts'
import { craft, reclaimStations } from './craft.ts'
import { dropJunk, snapshot } from './inventory.ts'
import { openings } from './world.ts'

/** 바위를 헤쳐 갈 돌 곡괭이가 남아 있는가 */
export const hasPick = (bot: Bot) => bot.inventory.items().some((i) => i.name === 'stone_pickaxe' && i.maxDurability - (i.durabilityUsed ?? 0) > 10)

export async function stockPicks(ctx: Ctx) {
  const { bot } = ctx
  if (openings(bot).length >= 6 || Date.now() < picksRetryAt) return
  await dropJunk(ctx)
  if (hasPick(bot)) return
  const s = snapshot(bot)
  const n = Math.min(3, Math.floor(stoneCount(s) / 3), woodUnits(s) - (s.items.crafting_table ? 0 : 4))
  if (n <= 0) return
  picksRetryAt = Date.now() + 60_000
  for (let i = 0; i < n; i++) if (!(await attempt(craft(ctx, 'stone_pickaxe')))) break
  await reclaimStations(ctx)
}
let picksRetryAt = 0
