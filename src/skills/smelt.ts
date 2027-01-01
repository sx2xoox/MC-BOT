import type { Furnace } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { isLog, isPlanks } from '../core/items.ts'
import { stoneCount } from '../core/planner.ts'
import { deal, takeAll } from './clicks.ts'
import { craft, craftOnce, openStation, reclaimStations, uninterrupted } from './craft.ts'
import { count, snapshot } from './inventory.ts'
import { at } from './world.ts'

const MAX_FURNACES = 3
const [INPUT_SLOT, FUEL_SLOT, OUTPUT_SLOT] = [0, 1, 2]

async function withFurnace(ctx: Ctx, pos: Vec3, fn: (f: Furnace) => Promise<void>) {
  const block = at(ctx.bot, pos)
  if (block?.name !== 'furnace') throw new SkillFailed('화로가 사라짐')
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

/** input 재료를 최대 limit개 굽는다. 돌이 넉넉하면 화로를 늘려 동시에 굽는다. */
export async function smelt(ctx: Ctx, input: string, limit = 64, fuel = coalFuel(ctx)) {
  const { bot } = ctx
  const fuelHave = count(bot, fuel.item)
  const total = Math.min(count(bot, input), limit, Math.floor(fuelHave * fuel.perItem))
  if (!total) return
  const fuelFor = (furnaces: number) => Math.ceil(Math.ceil(total / furnaces) / fuel.perItem) * furnaces
  let n = Math.min(Math.ceil(total / 3), MAX_FURNACES)
  while (n > 1 && fuelFor(n) > fuelHave) n--
  while (count(bot, 'furnace') < n && stoneCount(snapshot(bot)) >= 12) await craft(ctx, 'furnace')
  n = Math.min(n, Math.max(1, count(bot, 'furnace')))

  const jobs: { pos: Vec3; amount: number }[] = []
  let left = total
  for (let i = 0; i < n; i++) {
    const amount = Math.ceil(left / (n - i))
    left -= amount
    const block = await openStation(ctx, 'furnace', jobs.map((j) => j.pos))
    jobs.push({ pos: block.position, amount })
  }

  const id = (name: string) => bot.registry.itemsByName[name].id
  for (const job of jobs) {
    await withFurnace(ctx, job.pos, async (f) => {
      await deal(bot, f as never, id(fuel.item), Array(Math.ceil(job.amount / fuel.perItem)).fill(FUEL_SLOT))
      await deal(bot, f as never, id(input), Array(job.amount).fill(INPUT_SLOT))
    })
  }
  ctx.log.event('smelt', { input, total, furnaces: n }, `${input} ${total}개 제련 (화로 ${n}개)`)

  const waitMs = Math.max(...jobs.map((j) => j.amount)) * 10_000 + 1500
  for (const end = Date.now() + waitMs; Date.now() < end;) { ctx.progress(); await ctx.sleep(500) }
  for (const job of jobs) {
    await attempt(withFurnace(ctx, job.pos, async (f) => { if (f.outputItem()) await takeAll(bot, f as never, OUTPUT_SLOT) }))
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
