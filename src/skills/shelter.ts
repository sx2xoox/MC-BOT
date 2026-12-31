import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { isBed, isPlanks, isWool } from '../core/items.ts'
import { dig, pickup, placeAt, safeToOpen, sealSelf } from './blocks.ts'
import { craft, reclaimStations } from './craft.ts'
import { count, fillerCount, find } from './inventory.ts'
import { stepTo } from './move.ts'
import { DIRS, at, canSleepNow, feet, isAir, isEnclosed, isNight, isPassable, isSolid, openings, reachesSky } from './world.ts'

/** 발밑을 3칸 파고 들어가 위를 막는다. 이미 굴 안이면 뚫린 곳만 막는다. */
export async function bunker(ctx: Ctx) {
  const { bot } = ctx
  if (isEnclosed(bot)) return
  await attempt(stepTo(ctx, feet(bot)))
  for (let i = 0; i < 3 && reachesSky(bot); i++) {
    const below = feet(bot).offset(0, -1, 0)
    const under = at(bot, below.offset(0, -1, 0))
    if (!isSolid(under) || !safeToOpen(ctx, below)) break // 아래가 동굴·물이면 여기서 멈추고 주변을 막는다
    if (!(await attempt(dig(ctx, below)))) break
    for (let t = 0; t < 20 && feet(bot).y > below.y; t++) await ctx.sleep(50)
    await attempt(pickup(ctx, 1.5, undefined, 600))
  }
  if (!fillerCount(bot)) await gatherFiller(ctx)
  if (!(await sealSelf(ctx))) throw new SkillFailed(`벙커를 완전히 막지 못함 (${openings(bot).map((p) => `${p} ${at(bot, p)?.name}`).join(', ')})`)
  ctx.log.event('shelter', { pos: feet(bot) }, '벙커 완성')
}

/** 막을 블록이 없으면 발치의 벽을 파서 얻는다. */
async function gatherFiller(ctx: Ctx) {
  for (const d of DIRS) {
    const p = feet(ctx.bot).plus(d)
    if (!isSolid(at(ctx.bot, p)) || !safeToOpen(ctx, p)) continue
    if (await attempt(dig(ctx, p))) await pickup(ctx, 2.5, undefined, 2000)
    if (fillerCount(ctx.bot) >= 2) return
  }
}

const woolReady = (ctx: Ctx) => ctx.bot.inventory.items().find((i) => isWool(i.name) && count(ctx.bot, i.name) >= 3)
export const canUseBed = (ctx: Ctx) =>
  !!find(ctx.bot, isBed) || (!!woolReady(ctx) && count(ctx.bot, isPlanks) + count(ctx.bot, (n) => n.endsWith('_log')) * 4 >= 7)

/** 침대를 만들어 설치하고 잔다. 성공하면 true. 어떤 이유로든 못 자면 false → 벙커로 대체. */
export async function sleepInBed(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  if (!canUseBed(ctx)) return false
  if (!find(bot, isBed)) {
    const wool = woolReady(ctx)!
    if (!(await attempt(craft(ctx, wool.name.replace('_wool', '_bed'))))) return false
    await reclaimStations(ctx)
  }
  while (!canSleepNow(bot) && isNight(bot)) { ctx.progress(); await ctx.sleep(250) }

  const f = feet(bot)
  const flat = (x: number, z: number) => { const p = f.offset(x, 0, z); return isPassable(at(bot, p)) && isSolid(at(bot, p.offset(0, -1, 0))) }
  // 침대는 바라보는 방향으로 머리가 놓이므로 직선으로 두 칸이 비어야 한다
  const dir = DIRS.find((d) => flat(d.x, d.z) && flat(d.x * 2, d.z * 2))
  if (!dir) return false
  const foot = f.plus(dir)
  for (const p of [foot, foot.plus(dir)]) if (!isAir(at(bot, p))) await attempt(ctx.guard(bot.dig(at(bot, p)!, true), 3000, '풀 제거'))
  if (!(await attempt(placeAt(ctx, foot, isBed)))) return false
  let slept = false
  const bed = at(bot, foot)
  if (bed && bot.isABed(bed)) {
    slept = await attempt((async () => {
      await ctx.guard(bot.sleep(bed), 5000, '취침')
      ctx.log.event('sleep', {}, '침대에서 취침')
      while (bot.isSleeping) { ctx.progress(); await ctx.sleep(200) }
    })())
    slept = slept && !isNight(bot)
  }
  if (await attempt(dig(ctx, foot))) await pickup(ctx, 4, isBed, 4000)
  return slept
}

/** 밀폐된 곳에서 아침까지(또는 stop이 true가 될 때까지) 기다린다. */
export async function waitInside(ctx: Ctx, stop: () => boolean) {
  while (!stop()) {
    if (!isEnclosed(ctx.bot)) await bunker(ctx)
    ctx.progress()
    await ctx.sleep(500)
  }
}
