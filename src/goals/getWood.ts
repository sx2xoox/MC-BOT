import type { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { isLog } from '../core/items.ts'
import { beforeNether, bestTool, coalCount, logCount, NETHER_WOOD, START_LOGS, woodNeeded, woodUnits } from '../core/planner.ts'
import { pickFood } from '../skills/eat.ts'
import { collect, findBlocks } from '../skills/gather.ts'
import { findPrey, hunt } from '../skills/hunt.ts'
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
    : Math.ceil((need - woodUnits(s)) / 4) + (s.route === 'speedrun' && !coalCount(s) ? FUEL_LOGS : 2))
  const logs = Object.keys(bot.registry.blocksByName).filter(isLog)
  // 절벽 위 나무는 가까워 보여도 길이 없다. 오르막은 더 멀리 치고, 걸어 오를 수 없게 가파르면 고르지 않는다
  const side = (p: Vec3) => Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z)
  const rise = (p: Vec3) => Math.abs(p.y - bot.entity.position.y)
  for (let fails = 0, barren = 0; logCount(snapshot(bot)) < target;) {
    // 나무가 드문 데서 굶도록 헤매면 체력이 1까지 떨어진다. 눈에 띄는 동물이 있으면 잡아 둔다
    const prey = bot.food <= HUNGRY && !pickFood(bot) ? findPrey(ctx) : undefined
    if (prey && await attempt(hunt(ctx, prey))) continue
    // 높은 곳의 원목은 발판이 필요해 경로 계산만 낭비하므로, 땅에서 손이 닿는 것만 캔다
    const log = fails >= MAX_FAILS ? undefined : findBlocks(ctx, logs, 64, (p) => rise(p) <= side(p) * 0.8 + 6 && !ctx.memory.dangerous(p) && heightAboveGround(ctx, p) <= 5 && grownOutside(ctx, p), 512)
      .sort((a, b) => side(a) + 2 * rise(a) - side(b) - 2 * rise(b))[0]
    if (log) { if (await attempt(collect(ctx, log))) fails = barren = 0; else fails++; continue }
    // 도구와 방패를 만들 만큼은 있으면 나머지는 지나는 길에 구한다
    if (!atLeast && barren >= MAX_BARREN && woodUnits(snapshot(bot)) >= BARE_WOOD) {
      ctx.memory.deferred.set('GET_WOOD', Date.now() + 10 * 60_000)
      ctx.log.event('defer', { stage: 'GET_WOOD' }, '주변에 나무가 드물어 있는 만큼으로 넘어감')
      return
    }
    fails = 0; barren++
    await explore(ctx)
  }
}
/** 석탄이 아직 없으면 첫 철을 구울 몫까지 벤다. 나무 몇 그루가 10초면 되는데 석탄을 찾다가 2분을 쓴다 */
const FUEL_LOGS = 6
const HUNGRY = 10, MAX_FAILS = 3, MAX_BARREN = 3, BARE_WOOD = 20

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
