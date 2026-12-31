import type { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { isLog } from '../core/items.ts'
import { bestTool, logCount, START_LOGS, woodNeeded, woodUnits } from '../core/planner.ts'
import { collect, findBlocks } from '../skills/gather.ts'
import { snapshot } from '../skills/inventory.ts'
import { explore } from '../skills/move.ts'
import { at, isPassable } from '../skills/world.ts'
import { ensureSurface } from './surface.ts'

/** 원목 채집. 처음엔 14개, 중간 회귀 시엔 부족분 + 여유 2개. */
export async function getWood(ctx: Ctx) {
  const { bot } = ctx
  if (woodUnits(snapshot(bot)) >= woodNeeded(snapshot(bot))) return // 일시적 동기화 오류로 불려 온 경우
  await ensureSurface(ctx)
  const s = snapshot(bot)
  const target = logCount(s) + Math.max(1, bestTool(s, 'pickaxe') < 0
    ? START_LOGS + 2 - Math.floor(woodUnits(s) / 4)
    : Math.ceil((woodNeeded(s) - woodUnits(s)) / 4) + 2)
  const logs = Object.keys(bot.registry.blocksByName).filter(isLog)
  while (logCount(snapshot(bot)) < target) {
    // 높은 곳의 원목은 발판이 필요해 경로 계산만 낭비하므로, 땅에서 손이 닿는 것만 캔다
    const log = findBlocks(ctx, logs, 64, (p) => heightAboveGround(ctx, p) <= 5)[0]
    if (log) await attempt(collect(ctx, log))
    else await explore(ctx)
  }
}

/** 원목 아래로 원목·잎·공기를 지나 땅까지의 칸 수 */
function heightAboveGround(ctx: Ctx, p: Vec3): number {
  for (let h = 1; h <= 12; h++) {
    const b = at(ctx.bot, p.offset(0, -h, 0))
    if (!b) return Infinity
    if (!isPassable(b) && !isLog(b.name) && !b.name.endsWith('_leaves')) return h
  }
  return Infinity
}
