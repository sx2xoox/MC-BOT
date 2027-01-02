import type { Furnace } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { isLog, isPlanks } from '../core/items.ts'
import { stoneCount, woodUnits } from '../core/planner.ts'
import { deal, standUp, takeAll } from './clicks.ts'
import { craft, craftOnce, openStation, reclaimStations, uninterrupted } from './craft.ts'
import { count, equipBestGear, find, hasShield, snapshot } from './inventory.ts'
import { at } from './world.ts'

const MAX_FURNACES = 6
const [INPUT_SLOT, FUEL_SLOT, OUTPUT_SLOT] = [0, 1, 2]

async function withFurnace(ctx: Ctx, pos: Vec3, fn: (f: Furnace) => Promise<void>) {
  const block = at(ctx.bot, pos)
  if (block?.name !== 'furnace') throw new SkillFailed('화로가 사라짐')
  standUp(ctx.bot)
  const furnace = await ctx.guard(ctx.bot.openFurnace(block), 5000, '화로 열기')
  try { await uninterrupted(fn(furnace), 15_000, '화로 조작') } finally { furnace.close() }
  ctx.check()
}

export interface Fuel { item: string; perItem: number }

/** 연료 칸에는 한 종류만 들어가므로 가장 많이 가진 석탄류 하나를 고른다. */
function coalFuel(ctx: Ctx): Fuel {
  const item = count(ctx.bot, 'coal') >= count(ctx.bot, 'charcoal') ? 'coal' : 'charcoal'
  if (!count(ctx.bot, item)) throw new SkillFailed('연료 없음')
  return { item, perItem: 8 }
}

/** 같은 수종의 판자를 n개 이상 만들어 연료로 쓴다. */
export async function plankFuel(ctx: Ctx, items: number): Promise<Fuel> {
  const { bot } = ctx
  const n = Math.ceil(items / 1.5)
  const species = [...new Set(bot.inventory.items().filter((i) => isLog(i.name) || isPlanks(i.name)).map((i) => i.name.replace(/_(log|stem|planks)$/, '')))]
  const logs = (sp: string) => count(bot, `${sp}_log`) + count(bot, `${sp}_stem`)
  const best = species.map((sp) => ({ sp, total: count(bot, `${sp}_planks`) + logs(sp) * 4 })).sort((a, b) => b.total - a.total)[0]
  if (!best || best.total < n) throw new SkillFailed('연료로 쓸 나무 부족')
  const item = `${best.sp}_planks`
  // 화로마다 끝수를 올림하므로, 여러 화로에 나눠 구울 몫까지 만든다
  const spread = Math.min(best.total, n + MAX_FURNACES - 1)
  while (count(bot, item) < spread && (count(bot, item) < n || logs(best.sp) > 0)) await craftOnce(ctx, item)
  return { item, perItem: 1.5 }
}

/** 화로 하나에는 한 가지만 들어간다. 가장 오래 걸리는 화로가 빨리 끝나도록 종류마다 화로를 나눠 준다. */
export function allot(amounts: number[], furnaces: number): { kind: number; amount: number }[] {
  const share: number[] = amounts.map((n) => (n > 0 ? 1 : 0))
  for (let left = furnaces - share.reduce((a, b) => a + b, 0); left > 0; left--) {
    const slowest = amounts.reduce((best, n, i) => (n / (share[i] || 1) > amounts[best] / (share[best] || 1) ? i : best), 0)
    if (amounts[slowest] / share[slowest] <= 3) break // 30초 안쪽이면 화로를 더 놓는 시간이 아깝다
    share[slowest]++
  }
  return amounts.flatMap((n, kind) => Array.from({ length: share[kind] }, (_, i) => ({ kind, amount: Math.floor((n + i) / share[kind]) })).filter((j) => j.amount > 0))
}

/** 부서진 방패를 남은 철과 판자로 다시 만든다. 엔드에서는 철도 나무도 나지 않는다 */
export async function remakeShield(ctx: Ctx): Promise<void> {
  const { bot, memory } = ctx
  if (hasShield(bot) || find(bot, 'shield') || memory.banned('shield') || woodUnits(snapshot(bot)) < 6) return
  if (!count(bot, 'iron_ingot') && !(count(bot, 'raw_iron') && count(bot, 'furnace') && count(bot, 'coal'))) return
  memory.ban('shield', 2 * 60_000)
  await attempt((async () => { if (!count(bot, 'iron_ingot')) await smelt(ctx, 'raw_iron', 1); await craft(ctx, 'shield') })())
  await equipBestGear(ctx)
  await attempt(reclaimStations(ctx))
}

/** input 재료를 최대 limit개 굽는다. */
export const smelt = async (ctx: Ctx, input: string, limit = 64, fuel = coalFuel(ctx)) => smeltTogether(ctx, [input], fuel, limit)

/** 여러 재료를 한꺼번에 굽는다. 돌이 넉넉하면 화로를 늘려 동시에 굽는다. */
export async function smeltTogether(ctx: Ctx, inputs: string[], fuel = coalFuel(ctx), limit = 64) {
  const { bot } = ctx
  const fuelHave = count(bot, fuel.item)
  let room = Math.min(limit, Math.floor(fuelHave * fuel.perItem))
  const affordable = Math.max(1, count(bot, 'furnace') + Math.floor(Math.max(0, stoneCount(snapshot(bot)) - 4) / 8))
  // 화로가 모자라면 앞의 것(철)과 많은 것부터 굽고 나머지는 다음에 굽는다
  inputs = [inputs[0], ...inputs.slice(1).sort((a, b) => count(bot, b) - count(bot, a))].slice(0, affordable)
  const amounts = inputs.map((name) => { const n = Math.min(count(bot, name), room); room -= n; return n })
  const total = amounts.reduce((a, b) => a + b, 0)
  if (!total) return
  const fuelFor = (jobs: { amount: number }[]) => jobs.reduce((sum, j) => sum + Math.ceil(j.amount / fuel.perItem), 0)
  const kinds = amounts.filter(Boolean).length
  let n = Math.max(kinds, Math.min(MAX_FURNACES, affordable))
  while (n > kinds && fuelFor(allot(amounts, n)) > fuelHave) n--
  const plan = allot(amounts, n)
  while (count(bot, 'furnace') < plan.length && stoneCount(snapshot(bot)) >= 12) await craft(ctx, 'furnace')

  const jobs: { pos: Vec3; input: string; amount: number }[] = []
  for (const { kind, amount } of plan) {
    const block = await openStation(ctx, 'furnace', jobs.map((j) => j.pos))
    jobs.push({ pos: block.position, input: inputs[kind], amount })
  }

  const id = (name: string) => bot.registry.itemsByName[name].id
  for (const job of jobs) {
    await withFurnace(ctx, job.pos, async (f) => {
      await deal(bot, f as never, id(fuel.item), Array(Math.ceil(job.amount / fuel.perItem)).fill(FUEL_SLOT))
      await deal(bot, f as never, id(job.input), Array(job.amount).fill(INPUT_SLOT))
    })
  }
  ctx.log.event('smelt', { inputs, total, furnaces: jobs.length }, `${inputs.join('·')} ${total}개 제련 (화로 ${jobs.length}개)`)

  const waitMs = Math.max(...jobs.map((j) => j.amount)) * 10_000 + 1500
  for (const end = Date.now() + waitMs; Date.now() < end;) { ctx.progress(); await ctx.sleep(500) }
  for (const [i, job] of jobs.entries()) {
    const emptied = await attempt(withFurnace(ctx, job.pos, async (f) => {
      if (f.outputItem()) await takeAll(bot, f as never, OUTPUT_SLOT)
      if (f.inputItem() || f.outputItem()) throw new SkillFailed('덜 구워짐')
    }))
    // 돌로 금세 또 만들 수 있으니, 다 비운 화로는 하나만 챙기고 두고 간다
    if (emptied && i > 0 && stoneCount(snapshot(bot)) >= 16) ctx.memory.stations = ctx.memory.stations.filter((st) => !st.pos.equals(job.pos))
  }
  // 덜 구워진 재료·남은 연료는 화로를 캐면 함께 떨어진다
  await reclaimStations(ctx)
}

/** 석탄이 없으면 원목으로 목탄을 만든다. */
export async function ensureFuel(ctx: Ctx, coal: number) {
  const missing = coal - Math.max(count(ctx.bot, 'coal'), count(ctx.bot, 'charcoal'))
  if (missing <= 0) return
  const log = ctx.bot.inventory.items().filter((i) => isLog(i.name)).sort((a, b) => b.count - a.count)[0]
  if (!log || log.count < missing + 1) throw new SkillFailed('연료로 쓸 원목 부족')
  const fuel = await plankFuel(ctx, missing)
  await smelt(ctx, log.name, missing, fuel)
}
