import { dropName } from '../core/compat.ts'
import type { Entity } from 'prismarine-entity'
import type { Block } from 'prismarine-block'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { locate, type Ray } from '../core/stronghold.ts'
import { COOKABLE, isLog } from '../core/items.ts'
import { canBurnPlanks, coalCount, cookedCount, woodUnits } from '../core/planner.ts'
import { craftOnce, reclaimStations } from '../skills/craft.ts'
import { brushOff, threats } from '../skills/combat.ts'
import { collect, findBlocks } from '../skills/gather.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { findPrey, hunt } from '../skills/hunt.ts'
import { plankFuel, remakeShield, smelt } from '../skills/smelt.ts'
import { dig, pickup } from '../skills/blocks.ts'
import { hasPick, stockPicks, stockShovel } from '../skills/picks.ts'
import { count, dropJunk, equip, equipToolFor, fillerCount, find, snapshot } from '../skills/inventory.ts'
import { fillBucket, findWater } from '../skills/bucket.ts'
import { diveIn } from '../skills/dive.ts'
import { crossWater, explore, goals, goTo, nearestStandable } from '../skills/move.ts'
import { quarry, routeTo } from '../skills/route.ts'
import { runStraight } from '../skills/run.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { bedsOnTheWay } from './beds.ts'
import { getWood } from './getWood.ts'
import { ensureSurface } from './surface.ts'
import { isLiquid, isPassable, DIRS, at, dimensionOf, feet, isNight, reachesSky } from '../skills/world.ts'

const SIGHT = 128
const LOW_WOOD = 12
const END_FILLER = 260
const flat = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z)
/** 두 번 던지는 사이에 옆으로 비키는 거리. 눈이 나는 방향은 아주 정확해서 이만큼이면 충분하다 */
const SIDESTEP = 16
/** 곧장 달리다 막혔을 때 길을 셈해 넘어갈 거리 */
const LEG = 14

/** 눈을 만들어 요새를 찾고, 포탈 방까지 파고들어 틀을 채우고 엔드로 들어간다. */
export async function stronghold(ctx: Ctx) {
  const { bot, memory } = ctx
  await makeEyes(ctx)
  if (dropped(bot) && !memory.banned('eyes')) { memory.ban('eyes', 15_000); await collectEyes(ctx) } // 줍다가 끊긴 눈
  await dropJunk(ctx)
  await stockPicks(ctx)
  if (bot.entity.onGround && !bot.entity.isInWater) await stockShovel(ctx)
  if (!threats(bot).length && bot.entity.onGround && !bot.entity.isInWater) await remakeShield(ctx)
  // 땅속에서 곡괭이가 다 부러졌는데 나무가 없으면 맨손으로 바위를 판다. 방패도 다시 만들 수 있게 내려가기 전에 채운다
  const close = !!memory.stronghold && flat(memory.stronghold, bot.entity.position) < NEARBY
  if (close && woodUnits(snapshot(bot)) < LOW_WOOD && reachesSky(bot) && bot.entity.position.y > 50 && !bot.entity.isInWater && !isNight(bot) && !threats(bot).length && !memory.banned('timber')) {
    memory.ban('timber', 10 * 60_000)
    await attempt(getWood(ctx, LOW_WOOD + 4))
  }
  await forage(ctx)
  // 드래곤에게 튕겨 떨어질 때 받아 줄 물이다. 엔드에는 물이 없으니 가는 길에 떠 간다
  // 하나는 엔더맨을 막는 데 쓰므로 둘을 가져간다. 둘째는 지나는 길에 물이 있을 때만 뜬다
  const water = count(bot, 'bucket') && !memory.banned('refill') ? findWater(ctx) : undefined
  if (water && (!count(bot, 'water_bucket') || (count(bot, 'water_bucket') < 2 && water.distanceTo(bot.entity.position) < 12 && !bot.entity.isInWater))) {
    memory.ban('refill', 60_000)
    await attempt(fillBucket(ctx))
  }
  const frames = findBlocks(ctx, ['end_portal_frame'], SIGHT, undefined, 12)
  // 수정 열 개에 오르는 데 블록이 이백 개 넘게 든다. 엔드에서는 얼마 없는 것을 드래곤을 피해 가며 캐야 하니 여기 바위에서 채운다
  if (frames.length && fillerCount(bot) < END_FILLER && hasPick(bot) && bot.entity.position.y < 55 && !reachesSky(bot) && !memory.banned('endFiller')) {
    memory.ban('endFiller', 10 * 60_000)
    await attempt(quarry(ctx, END_FILLER))
    return
  }
  if (frames.length) return openPortal(ctx, frames)
  if (!memory.stronghold) memory.stronghold = await triangulate(ctx)
  const target = memory.stronghold
  if (memory.sunk && (reachesSky(bot) || bot.entity.position.y > 55)) memory.sunk = false
  if (!memory.sunk && flat(target, bot.entity.position) > 24) return trek(ctx, target)
  // 바로 위까지 왔는데 포탈 방이 보이지 않으면 요새 깊이까지 내려가 둘레를 본다
  if (wet(bot, feet(bot)) && !nearestStandable(bot, 40, (p) => !wet(bot, p))) {
    if (!(await diveIn(ctx, target))) throw new SkillFailed('바다 밑으로 들어갈 데가 없음')
  }
  await tunnelTo(ctx, new Vec3(target.x, 32, target.z), 3, { maxSteps: 200 })
  memory.stronghold = null
}

/** 엔드에서는 먹을 것이 나지 않는다. 가는 길에 보이는 동물을 잡고, 모자라면 찾아다녀서라도 채워 굽는다 */
const END_FOOD = 14, NEAR_FOOD = 10, LOW_FOOD = 6, PREY_RANGE = 24, NEARBY = 200
const raw = (ctx: Ctx) => Object.keys(COOKABLE).filter((n) => count(ctx.bot, n) > 0)
const meat = (ctx: Ctx) => cookedCount(snapshot(ctx.bot)) + count(ctx.bot, (n) => n in COOKABLE)
async function forage(ctx: Ctx) {
  const { bot, memory } = ctx
  if (cookedCount(snapshot(bot)) >= END_FOOD || !reachesSky(bot) || bot.entity.position.y < 50) return
  const near = !!memory.stronghold && flat(memory.stronghold, bot.entity.position) < NEARBY
  // 굶은 채 내려가면 드래곤 앞에서 체력이 한 칸도 차지 않는다
  // 바다 위에서는 찾아다녀 봐야 짐승이 없다
  const search = meat(ctx) < (near ? NEAR_FOOD : LOW_FOOD) && !memory.banned('larder') && !bot.entity.isInWater
  if (isNight(bot) && !search) return
  for (let walks = 0; meat(ctx) < END_FOOD;) {
    const prey = findPrey(ctx, search ? 64 : PREY_RANGE)
    if (prey) { if (!(await attempt(hunt(ctx, prey)))) memory.ban(`prey${prey.id}`, 120_000); continue }
    if (!search || ++walks > 5) { if (search) memory.ban('larder', 240_000); break }
    await explore(ctx)
  }
  if (!raw(ctx).length || (meat(ctx) < END_FOOD && bot.food > 12)) return
  if (!coalCount(snapshot(bot))) await attempt(firewood(ctx))
  await attempt((async () => {
    for (const name of raw(ctx)) await smelt(ctx, name, 64, coalCount(snapshot(bot)) ? undefined : await plankFuel(ctx, count(bot, name)))
  })())
  await attempt(reclaimStations(ctx))
}

/** 석탄이 없으면 고기를 구울 만큼 곁의 나무를 벤다 */
async function firewood(ctx: Ctx) {
  const { bot } = ctx
  const logs = Object.keys(bot.registry.blocksByName).filter(isLog)
  const enough = () => canBurnPlanks(snapshot(bot), count(bot, (n) => n in COOKABLE))
  for (let tries = 0; !enough() && tries < 6; tries++) {
    const log = findBlocks(ctx, logs, 48, (p) => p.y < bot.entity.position.y + 4, 1)[0]
    if (!log) return
    await attempt(collect(ctx, log))
  }
}

/** 엔드에 뛰어들기 전에 먹고 체력을 채운다 */
async function recover(ctx: Ctx) {
  const { bot } = ctx
  for (const end = Date.now() + 40_000; bot.health < 18 && Date.now() < end && (bot.food >= 18 || pickFood(bot));) {
    if (bot.food < 20) await attempt(eat(ctx, 20))
    ctx.progress()
    await ctx.sleep(250)
  }
}

async function makeEyes(ctx: Ctx) {
  const { bot } = ctx
  const pearls = count(bot, 'ender_pearl')
  if (!pearls) return
  while (count(bot, 'blaze_powder') < pearls && count(bot, 'blaze_rod')) await craftOnce(ctx, 'blaze_powder')
  while (count(bot, 'blaze_powder') && count(bot, 'ender_pearl')) await craftOnce(ctx, 'ender_eye')
}

/** 첫 번째로 던진 방향. 옆으로 비키다 적을 만나 끊겨도 눈을 다시 던지지 않게 기억해 둔다 */
let first: Ray | null = null
async function triangulate(ctx: Ctx): Promise<Vec3> {
  const { bot, memory, log } = ctx
  const a = first ??= await throwEye(ctx)
  await collectEyes(ctx)
  const n = Math.hypot(a.dx, a.dz)
  /** 첫 방향의 직선에서 옆으로 벗어난 거리 */
  const aside = () => Math.abs((bot.entity.position.x - a.x) * a.dz - (bot.entity.position.z - a.z) * a.dx) / n
  if (flat(new Vec3(a.x, 0, a.z), bot.entity.position) > 300) { first = null; throw new SkillFailed('첫 눈을 던진 데서 너무 멀어짐') }
  // 물에 떠서는 길찾기가 듣지 않는다. 곧장 옆으로 헤엄친다
  if (bot.entity.isInWater) {
    memory.divingUntil = Date.now() + 20_000
    try { await attempt(crossWater(ctx, Math.atan2(a.dx, -a.dz), SIDESTEP + 2)) } finally { memory.divingUntil = 0 }
  }
  for (const s of [1, -1, 2, -2]) {
    if (aside() > SIDESTEP / 2 || bot.entity.isInWater) break
    await attempt(goTo(ctx, new goals.GoalNearXZ(a.x - (a.dz / n) * SIDESTEP * s, a.z + (a.dx / n) * SIDESTEP * s, 2), 12_000))
  }
  if (aside() <= SIDESTEP / 2) { await explore(ctx); throw new SkillFailed('옆으로 비켜설 수 없음') }
  const b = await throwEye(ctx)
  const hit = locate(a, b)
  first = null
  if (!hit) { first = b; throw new SkillFailed('던진 두 눈의 방향이 만나지 않음') }
  const found = new Vec3(hit.x, 32, hit.z)
  memory.stronghold = found // 눈을 줍다 끊겨도 잊지 않는다
  await collectEyes(ctx)
  log.event('stronghold', { pos: found }, `엔더 요새 @ (${hit.x}, ${hit.z}), ${Math.round(flat(found, bot.entity.position))}칸 앞`)
  return found
}

/** 엔더의 눈을 던져 나는 방향을 잰다. 깨지지 않고 가까이 떨어지면 줍는다. */
async function throwEye(ctx: Ctx): Promise<Ray> {
  const { bot, memory } = ctx
  // 바다 위에서도 던진다. 떠 있는 동안 뭍을 찾으러 가느라 끊기지 않게 한다
  if (bot.entity.isInWater) { memory.divingUntil = Date.now() + 15_000; bot.setControlState('jump', true) }
  try { return await cast(ctx) } finally { memory.divingUntil = 0; bot.setControlState('jump', false) }
}
async function cast(ctx: Ctx): Promise<Ray> {
  const { bot, memory } = ctx
  const item = find(bot, 'ender_eye')
  if (!item) throw new SkillFailed('엔더의 눈이 없음')
  await equip(ctx, item)
  const known = new Set(Object.keys(bot.entities))
  await bot.look(0, Math.PI / 2, true) // 블록을 누르지 않게 하늘을 본다
  await ctx.sleep(150)
  memory.eyesUsed = true
  bot.activateItem()
  let eye: Entity | undefined
  for (let t = 0; t < 40 && !eye; t++) {
    await ctx.sleep(25)
    eye = Object.values(bot.entities).find((e) => !known.has(String(e.id)) && /^(eye_of_ender|ender_eye)/.test(e.name ?? ''))
  }
  if (!eye) throw new SkillFailed('던진 눈이 보이지 않음')
  const from = eye.position.clone()
  let last = from
  for (let t = 0; t < 120 && bot.entities[eye.id]; t++) { last = eye.position.clone(); ctx.progress(); if (flat(from, last) > 9) break; await ctx.sleep(25) }
  if (flat(from, last) < 2) {
    // 눈은 벽을 지나가므로, 옆으로 가지 않았다면 바로 밑이 요새다
    memory.stronghold = new Vec3(Math.floor(last.x), 32, Math.floor(last.z))
    first = null
    throw new SkillFailed('눈이 나아가지 않음: 바로 밑이 요새')
  }
  if (process.env.DEBUG_BOT) console.debug(`  · 눈 ${from} → ${last}`)
  return { x: from.x, z: from.z, dx: last.x - from.x, dz: last.z - from.z }
}

/** 던진 눈은 다섯에 넷이 깨지지 않고 떨어진다. 하나라도 모자라면 포탈을 열지 못하므로 줍고 간다 */
async function collectEyes(ctx: Ctx) {
  const { bot } = ctx
  const flying = () => Object.values(bot.entities).some((e) => /^(eye_of_ender|ender_eye)/.test(e.name ?? ''))
  for (let t = 0; t < 120 && flying(); t++) { ctx.progress(); await ctx.sleep(25) }
  await ctx.sleep(500)
  if (bot.entity.isInWater) return fish(ctx)
  await attempt(pickup(ctx, 24, isEye, 10_000))
}
/** 물에 떨어진 것은 수면으로 떠오른다. 떠 있는 채로 헤엄쳐 가 줍는다 */
async function fish(ctx: Ctx) {
  const { bot, memory } = ctx
  const float = () => Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 24 && isEye(dropName(e) ?? ''))
  try {
    for (const end = Date.now() + 12_000; Date.now() < end;) {
      const item = float()
      if (!item) return
      memory.divingUntil = Date.now() + 2000
      const d = item.position.minus(bot.entity.position)
      await bot.look(Math.atan2(-d.x, -d.z), 0, true)
      bot.setControlState('jump', d.y > -1)
      bot.setControlState('forward', Math.hypot(d.x, d.z) > 0.4)
      ctx.progress()
      await ctx.sleep(50)
    }
  } finally { bot.clearControlStates(); memory.divingUntil = 0 }
}
const isEye = (n: string) => n === 'ender_eye'
const dropped = (bot: Ctx['bot']) => Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 24 && isEye(dropName(e) ?? ''))

/** 이보다 가까우면 지나쳐 가지 않게 둘레를 찾아다닌다 */
const AROUND = 120
/** 침대와 활 재료를 찾아다닐 때 쓴다. 아무 데로나 가면 요새에서 수천 칸씩 멀어지므로, 요새 쪽을 먼저 재고 그리로 가며 찾는다 */
export async function wander(ctx: Ctx) {
  const { bot, memory } = ctx
  if (!memory.stronghold && !memory.banned('locate')) {
    memory.ban('locate', 15_000)
    await ensureSurface(ctx)
    await attempt((async () => { await makeEyes(ctx); memory.stronghold = await triangulate(ctx) })())
  }
  const target = memory.stronghold
  const from = bot.entity.position.clone()
  if (target && flat(target, from) > AROUND) {
    await trek(ctx, target, 10_000)
    if (flat(from, bot.entity.position) > 8) return
  }
  await explore(ctx)
}

/** 지상을 걸어 target 위까지 간다. 막히면 비켜 가고, 그래도 안 되면 파고 간다. */
async function trek(ctx: Ctx, target: Vec3, maxMs = 20_000) {
  const { bot } = ctx
  const way = target.minus(bot.entity.position)
  ctx.memory.mineHeading = DIRS.reduce((best, v, i) => (v.dot(way) > DIRS[best].dot(way) ? i : best), 0)
  await ensureSurface(ctx) // 나온 포탈이 깊은 동굴 속이면 길찾기가 동굴을 헤맨다
  await attempt(bedsOnTheWay(ctx))
  if (await runStraight(ctx, target, maxMs) > 6) return
  const from = bot.entity.position.clone()
  const left = flat(target, from), ahead = Math.atan2(target.z - from.z, target.x - from.x)
  for (const turn of [0, 0.7, -0.7]) {
    const d = Math.min(LEG, left)
    await attempt(goTo(ctx, new goals.GoalNearXZ(from.x + Math.cos(ahead + turn) * d, from.z + Math.sin(ahead + turn) * d, 4), 12_000))
    if (flat(from, bot.entity.position) > Math.min(12, left / 2)) return
  }
  await tunnelTo(ctx, new Vec3(Math.round(from.x + Math.cos(ahead) * 24), Math.round(from.y), Math.round(from.z + Math.sin(ahead) * 24)), 3)
}

async function smash(ctx: Ctx, nest: Vec3) {
  const { bot } = ctx
  const block = at(bot, nest)!
  await equipToolFor(ctx, block)
  await ctx.guard(bot.dig(block, true), bot.digTime(block) + 3000, '스포너 부수기')
}

const filled = (b: Block | null) => String(b?.getProperties().eye) === 'true'

/** 밑으로 파 내려가면 물이 따라 들어올 자리인가 */
const wet = (bot: Ctx['bot'], p: Vec3) => [-2, 0, 2].some((x) => [-2, 0, 2].some((z) => [0, -1, -2].some((y) => isLiquid(at(bot, p.offset(x, y, z))))))

async function openPortal(ctx: Ctx, frames: Vec3[]) {
  const { bot, memory, log } = ctx
  if (frames.length < 12) { // 아직 다 불러오지 못했다. 더 다가간다
    await tunnelTo(ctx, frames[0].offset(0, 4, 0), 6, { maxSteps: 160 })
    return
  }
  const mid = frames.reduce((s, p) => s.plus(p), new Vec3(0, 0, 0)).scaled(1 / frames.length).floored()
  /** 틀 바깥쪽, 틀 윗면 높이에서 설 칸. 허공이면 길을 내며 바닥을 깐다 */
  const outside = (f: Vec3) => { const d = DIRS.find((v) => f.minus(mid).dot(v) === 2)!; return f.plus(d).offset(0, 1, 0) }
  const reach = (f: Vec3) => bot.entity.position.offset(0, 1.62, 0).distanceTo(f.offset(0.5, 0.8, 0.5)) < 4.3
  const empty = () => frames.filter((f) => !filled(at(bot, f))).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  // 물속에서 파고들면 다섯 배 느리고 숨이 차서 자꾸 되올라온다. 뭍으로 나와 거기서 내려간다
  if (bot.entity.position.y - mid.y > 20 && wet(bot, feet(bot))) {
    const land = nearestStandable(bot, 40, (p) => !wet(bot, p))
    if (!(land && await attempt(goTo(ctx, new goals.GoalBlock(land.x, land.y, land.z), 20_000))) && !(await diveIn(ctx, mid))) throw new SkillFailed('바다 밑으로 들어갈 데가 없음')
  }
  if (!memory.eyesUsed || empty().length === 12) log.event('stronghold', { pos: mid, left: empty().length }, `엔드 포탈 방 발견 @ ${mid}`)
  // 스포너를 그냥 두면 좀벌레가 끝없이 나온다
  const nest = findBlocks(ctx, ['spawner'], 48, (p) => p.distanceTo(mid) < 12, 1)[0]
  if (nest) {
    brushOff(bot, 8000)
    if (nest.distanceTo(bot.entity.position) > 4) await routeTo(ctx, nest.offset(0, 1, 0))
    await attempt(smash(ctx, nest))
  }
  for (let f = empty()[0], tries = 0; f && tries < 24; f = empty()[0], tries++) {
    brushOff(bot, 8000)
    if (!reach(f)) await routeTo(ctx, outside(f))
    const eye = find(bot, 'ender_eye')
    if (!eye) throw new SkillFailed(`엔더의 눈이 ${empty().length}개 모자람`)
    await equip(ctx, eye)
    memory.eyesUsed = true
    await bot.lookAt(f.offset(0.5, 0.8, 0.5), true)
    await ctx.guard(bot.activateBlock(at(bot, f)!, new Vec3(0, 1, 0)), 3000, '눈 끼우기')
    for (let t = 0; t < 10 && !filled(at(bot, f)); t++) await ctx.sleep(50)
    ctx.progress()
  }
  if (empty().length) throw new SkillFailed('틀을 다 채우지 못함')
  // 오는 길에 놓은 블록이나 무너진 벽이 틀 위를 막고 있을 수 있다
  const blocking = (side: Vec3) => {
    const d = DIRS.reduce((best, v) => (mid.minus(side).dot(v) > mid.minus(side).dot(best) ? v : best))
    return [1, 2].flatMap((n) => [1, 0].map((up) => side.plus(d.scaled(n)).offset(0, up, 0))).filter((p) => !isPassable(at(bot, p)))
  }
  const cost = (side: Vec3) => side.distanceTo(bot.entity.position) + blocking(side).length * 3
  const side = frames.map(outside).sort((a, b) => cost(a) - cost(b))[0]
  if (!feet(bot).equals(side)) await attempt(routeTo(ctx, side))
  for (const p of blocking(side)) await attempt(dig(ctx, p))
  await recover(ctx)
  for (const end = Date.now() + 8000; Date.now() < end && dimensionOf(bot) !== 'the_end';) {
    await bot.lookAt(mid.offset(0.5, 1, 0.5), true)
    bot.setControlState('forward', true)
    ctx.progress()
    await ctx.sleep(50)
  }
  bot.clearControlStates()
  if (dimensionOf(bot) !== 'the_end') throw new SkillFailed('엔드 포탈에 들어가지 못함')
}
