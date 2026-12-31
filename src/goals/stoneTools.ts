import type { Ctx } from '../core/context.ts'
import { bestTool, stoneCount } from '../core/planner.ts'
import { STONE_TIER } from '../core/items.ts'
import { craft, openStation, reclaimStations } from '../skills/craft.ts'
import { gatherStone } from '../skills/gather.ts'
import { count, snapshot } from '../skills/inventory.ts'

const STONE_COST: Record<string, number> = { stone_pickaxe: 3, stone_sword: 2, stone_axe: 3, furnace: 8 }

/** 나무 곡괭이 → 돌 20개 → 돌 곡괭이·검·도끼·화로 */
export async function stoneTools(ctx: Ctx) {
  const { bot } = ctx
  if (bestTool(snapshot(bot), 'pickaxe') < 0) {
    // 돌이 이미 있으면(곡괭이가 깨진 경우) 나무 곡괭이를 거치지 않는다
    await craft(ctx, stoneCount(snapshot(bot)) >= 3 ? 'stone_pickaxe' : 'wooden_pickaxe')
    await reclaimStations(ctx)
  }
  const s = snapshot(bot)
  const todo = [
    ...(['pickaxe', 'sword', 'axe'] as const).filter((k) => bestTool(s, k) < STONE_TIER).map((k) => `stone_${k}`),
    ...(s.items.furnace ? [] : ['furnace']),
  ]
  const cost = todo.reduce((n, t) => n + STONE_COST[t], 0)
  if (stoneCount(s) < cost) await gatherStone(ctx, cost + 4)
  for (const item of todo) await craft(ctx, item)
  if (!todo.length && !count(bot, 'crafting_table')) await openStation(ctx, 'crafting_table')
  await reclaimStations(ctx)
}
