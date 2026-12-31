import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { isBed, isPlanks, isWool } from '../core/items.ts'
import { dig, pickup, safeToOpen, sealSelf } from './blocks.ts'
import { craft, reclaimStations } from './craft.ts'
import { count, equip, fillerCount, find } from './inventory.ts'
import { centerOn, goals, goTo, stepTo } from './move.ts'
import { DIRS, at, canSleepNow, feet, isAir, isEnclosed, isLiquid, isNight, isPassable, isSolid, openings, reachesSky } from './world.ts'

const GROUND = /^(grass_block|dirt|coarse_dirt|podzol|sand|red_sand|gravel|snow_block|stone|andesite|diorite|granite|deepslate|terracotta|sandstone)$/

/** 나무 위처럼 팔 수 없는 곳이면 가까운 맨땅으로 간다. */
async function goToGround(ctx: Ctx) {
  const { bot } = ctx
  const ids = Object.values(bot.registry.blocksByName).filter((b) => GROUND.test(b.name)).map((b) => b.id)
  const p = bot.findBlocks({ matching: ids, maxDistance: 32, count: 256 })
    .find((q) => isPassable(at(bot, q.offset(0, 1, 0))) && isPassable(at(bot, q.offset(0, 2, 0))) && !isLiquid(at(bot, q.offset(0, 1, 0))))
  if (p) await goTo(ctx, new goals.GoalBlock(p.x, p.y + 1, p.z), 30_000)
}

/** 발밑을 파서 곧장 내려간다. 아래가 물·용암이거나 maxFall칸보다 깊은 빈 곳이면 멈춘다. */
export async function sinkDown(ctx: Ctx, depth: number, stop: () => boolean = () => false, maxFall = 0) {
  const { bot } = ctx
  for (let i = 0; i < depth && !stop(); i++) {
    const below = feet(bot).offset(0, -1, 0)
    let fall = 0
    while (fall < maxFall && isAir(at(bot, below.offset(0, -1 - fall, 0)))) fall++
    if (!isSolid(at(bot, below.offset(0, -1 - fall, 0))) || !safeToOpen(ctx, below)) break
    if (!(await attempt(dig(ctx, below)))) break
    for (let t = 0; t < 20 && feet(bot).y > below.y - fall; t++) await ctx.sleep(50)
    await attempt(pickup(ctx, 1.5, undefined, 600))
  }
}

/** 발밑을 3칸 파고 들어가 위를 막는다. 이미 굴 안이면 뚫린 곳만 막는다. */
export async function bunker(ctx: Ctx) {
  const { bot } = ctx
  if (isEnclosed(bot)) return
  if (reachesSky(bot) && !GROUND.test(at(bot, feet(bot).offset(0, -1, 0))?.name ?? '')) await attempt(goToGround(ctx))
  await attempt(stepTo(ctx, feet(bot)))
  await sinkDown(ctx, 3, () => !reachesSky(bot))
  if (!fillerCount(bot)) await gatherFiller(ctx)
  if (!(await sealSelf(ctx))) {
    await ctx.sleep(500) // 막을 수 없는 자리에서 헛돌지 않게
    throw new SkillFailed(`벙커를 완전히 막지 못함 (${openings(bot).map((p) => `${p} ${at(bot, p)?.name}`).join(', ')})`)
  }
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

/** 침대는 바라보는 방향으로 머리가 놓이므로, 설 자리 앞으로 직선 두 칸이 평평한 곳을 가까운 순으로 찾는다. */
function bedSpot(ctx: Ctx) {
  const { bot } = ctx
  const origin = feet(bot)
  const flat = (p: Vec3) => isPassable(at(bot, p)) && isPassable(at(bot, p.offset(0, 1, 0))) && isSolid(at(bot, p.offset(0, -1, 0)))
  const stands: Vec3[] = []
  for (let x = -8; x <= 8; x++) for (let y = -2; y <= 2; y++) for (let z = -8; z <= 8; z++) stands.push(origin.offset(x, y, z))
  stands.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
  for (const stand of stands) {
    if (!flat(stand)) continue
    const dir = DIRS.find((d) => flat(stand.plus(d)) && flat(stand.plus(d).plus(d)))
    if (dir) return { stand, dir }
  }
  return null
}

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

  const spot = bedSpot(ctx)
  if (!spot) return false
  const { stand, dir } = spot
  if (!feet(bot).equals(stand) && !(await attempt(goTo(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), 10_000)))) return false
  if (!(await attempt(centerOn(ctx, stand)))) return false
  const foot = stand.plus(dir)
  for (const p of [foot, foot.plus(dir)]) if (!isAir(at(bot, p))) await attempt(ctx.guard(bot.dig(at(bot, p)!, true), 3000, '풀 제거'))
  const placed = await attempt((async () => {
    await equip(ctx, find(bot, isBed)!)
    // 머리 방향은 서버가 아는 시선으로 정해지는데, 시선은 다음 틱에야 전송되므로 잠시 기다렸다 놓는다
    await bot.lookAt(foot.offset(0.5, 0, 0.5), true)
    await ctx.sleep(150)
    await ctx.guard(bot.placeBlock(at(bot, foot.offset(0, -1, 0))!, new Vec3(0, 1, 0)), 6000, '침대 설치')
  })())
  if (!placed) return false
  await ctx.sleep(400) // 머리 쪽 블록은 조금 늦게 전송된다
  let slept = false
  const bed = at(bot, foot)
  if (bed && bot.isABed(bed)) {
    slept = await attempt((async () => {
      await ctx.guard(bot.sleep(bed), 5000, '취침')
      ctx.log.event('sleep', {}, '침대에서 취침')
      while (bot.isSleeping) { ctx.progress(); await ctx.sleep(200) }
    })())
    for (let t = 0; slept && isNight(bot) && t < 10; t++) await ctx.sleep(250) // 시간 갱신은 1초마다 온다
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
