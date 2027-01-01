import type { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { isLog } from '../core/items.ts'
import { beforeNether, bestTool, logCount, NETHER_WOOD, START_LOGS, woodNeeded, woodUnits } from '../core/planner.ts'
import { collect, findBlocks } from '../skills/gather.ts'
import { snapshot } from '../skills/inventory.ts'
import { explore } from '../skills/move.ts'
import { at, isPassable } from '../skills/world.ts'
import { ensureSurface } from './surface.ts'

/** 원목 채집. 처음엔 14개, 중간 회귀 시엔 부족분 + 여유 2개. */
export async function getWood(ctx: Ctx, atLeast = 0) {
  const { bot } = ctx
  // 인벤토리 동기화가 잠깐 어긋나 나무가 없어 보였던 경우, 다시 보이는 즉시 하던 단계로 돌아간다
  const need = Math.max(atLeast, woodNeeded(snapshot(bot)), beforeNether(snapshot(bot), ctx.memory) && woodUnits(snapshot(bot)) < NETHER_WOOD ? NETHER_WOOD : 0)
  const enough = () => woodUnits(snapshot(bot)) >= need
  if (!enough()) await ensureSurface(ctx, enough)
  if (enough()) return
  const s = snapshot(bot)
  const target = logCount(s) + Math.max(1, bestTool(s, 'pickaxe') < 0
    ? START_LOGS + 2 - Math.floor(woodUnits(s) / 4)
    : Math.ceil((need - woodUnits(s)) / 4) + 2)
  const logs = Object.keys(bot.registry.blocksByName).filter(isLog)
  while (logCount(snapshot(bot)) < target) {
    // 높은 곳의 원목은 발판이 필요해 경로 계산만 낭비하므로, 땅에서 손이 닿는 것만 캔다
    const log = findBlocks(ctx, logs, 64, (p) => !ctx.memory.dangerous(p) && heightAboveGround(ctx, p) <= 5 && grownOutside(ctx, p))[0]
    if (log) await attempt(collect(ctx, log))
    else await explore(ctx)
  }
}

/** 위로 원목·잎·빈칸만 있는 진짜 나무인가. 폐광 기둥도 원목이라 맨손으로 동굴에 들어가게 된다. */
function grownOutside(ctx: Ctx, p: Vec3): boolean {
  for (let h = 1; h <= 40; h++) {
    const b = at(ctx.bot, p.offset(0, h, 0))
    if (!b) return true // 월드 꼭대기
    if (!isPassable(b) && !isLog(b.name) && !b.name.endsWith('_leaves')) return false
  }
  return true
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
