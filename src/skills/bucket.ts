import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { inReach } from './blocks.ts'
import { count, equip, find } from './inventory.ts'
import { approachOre, findBlocks } from './gather.ts'
import { scoopLater } from './landing.ts'
import { goals, goNear, goTo, nearestStandable } from './move.ts'
import { at, center, dimensionOf, feet, isAir, isLiquid, isSolid, sees } from './world.ts'

/** 흐르는 물·용암이 아니라 양동이로 뜰 수 있는 원천 블록인가 */
export const isSource = (ctx: Ctx, p: Vec3, liquid: 'water' | 'lava') => {
  const b = at(ctx.bot, p)
  return b?.name === liquid && b.metadata === 0
}

/** 손에 든 양동이를 point를 바라보고 쓴다. 서버는 마지막으로 받은 시선으로 판정하므로 한 박자 기다린다. */
export async function useBucket(ctx: Ctx, name: string, point: Vec3, done: () => boolean) {
  const { bot } = ctx
  const item = find(bot, name)
  if (!item) throw new SkillFailed(`${name} 없음`)
  await equip(ctx, item)
  await bot.lookAt(point, true)
  await ctx.sleep(150)
  bot.activateItem()
  for (let t = 0; t < 20 && !done(); t++) await ctx.sleep(100)
  if (!done()) throw new SkillFailed(`${name} 사용 실패 ${bot.entity.position.toArray().map((n) => n.toFixed(1))} → ${point.toArray().map((n) => n.toFixed(1))} ${at(bot, point.floored())?.name}, 손 ${bot.heldItem?.name}x${bot.heldItem?.count}`)
  ctx.progress()
}

export const findWater = (ctx: Ctx) =>
  findBlocks(ctx, ['water'], 48, (p) => isSource(ctx, p, 'water') && isAir(at(ctx.bot, p.offset(0, 1, 0))), 400)[0]

/** 흑요석 10개를 만들 만큼 넓은 용암 호수의 한 칸 */
export function findLavaPool(ctx: Ctx, range = 48): Vec3 | undefined {
  const surface = findBlocks(ctx, ['lava'], range, (p) => isSource(ctx, p, 'lava') && isAir(at(ctx.bot, p.offset(0, 1, 0))), range > 48 ? 6000 : 400)
  return surface.find((p) => surface.filter((q) => q.y === p.y && q.distanceTo(p) <= 4).length >= 12)
}

/** 용암에 부어 둔 물을 도로 뜬다. 부은 칸과 그 뒤의 선 자리를 알고 있으니 찾아다닐 것이 없다 */
export async function rescoop(ctx: Ctx): Promise<boolean> {
  const { bot, memory } = ctx
  const { floodPour: pour, floodStand: stand } = memory
  if (!pour || !stand || !count(bot, 'bucket') || !isSource(ctx, pour, 'water') || stand.distanceTo(bot.entity.position) > 24) return false
  for (const mode of ['combat', 'travel'] as const) {
    if (count(bot, 'water_bucket')) break
    if (!feet(bot).equals(stand)) await attempt(goTo(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), 8000, mode))
    if (inReach(ctx, pour)) await attempt(useBucket(ctx, 'bucket', center(pour), () => count(bot, 'water_bucket') > 0))
  }
  if (count(bot, 'water_bucket')) memory.floodPour = null
  return count(bot, 'water_bucket') > 0
}

/** 엔드에는 물이 나지 않으니 보이는 것은 엔더맨을 막으려 붓고 못 걷은 제 물이다. 잃으면 드래곤에게 튕겨 떨어질 때 받을 것이 없다 */
export async function reclaimWater(ctx: Ctx): Promise<boolean> {
  const { bot, memory } = ctx
  if (!count(bot, 'bucket') || count(bot, 'water_bucket') || memory.banned('reclaim')) return false
  const water = findBlocks(ctx, ['water'], 48, (p) => isSource(ctx, p, 'water'), 64)[0]
  if (!water) return false
  memory.ban('reclaim', 10_000)
  ctx.log.event('water', { pos: water }, `두고 온 물을 도로 담으러 감 @ ${water}`)
  if (!inReach(ctx, water)) await attempt(goNear(ctx, water, 2, 8000))
  await attempt(useBucket(ctx, 'bucket', center(water), () => count(bot, 'water_bucket') > 0))
  return true
}

/** 가까운 물을 떠 온다. 보이는 물이 없으면 false. */
export async function fillBucket(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  if (await rescoop(ctx)) return true
  const water = findWater(ctx)
  if (!water) return false
  try {
    // 걸어서 못 가는 동굴 물이면 벽을 뚫고 간다
    if (!(await approachOre(ctx, water, false))) throw new SkillFailed('물에 접근하지 못함')
    // 서버는 시선이 벽에 막히면 물을 떠 주지 않으므로, 눈에서 곧게 보이는 물을 고른다
    const inSight = () => {
      const eye = bot.entity.position.offset(0, 1.62, 0)
      return findBlocks(ctx, ['water'], 6, (p) => isSource(ctx, p, 'water') && inReach(ctx, p) && sees(bot, eye, center(p)))
    }
    let targets = inSight()
    if (!targets.length && await attempt(goTo(ctx, new goals.GoalBlock(water.x, water.y, water.z), 8000, 'combat'))) targets = inSight() // 물속에 들어가 발밑에서 뜬다
    if (!targets.length) throw new SkillFailed('물이 가려져 있음')
    // 물풀이나 헤엄치는 물고기가 가리면 떠지지 않는다. 다른 칸을 겨눈다
    const had = count(bot, 'water_bucket'), filled = () => count(bot, 'water_bucket') > had
    for (const p of [targets[0], targets[1], targets.at(-1)]) if (p && !filled()) await attempt(useBucket(ctx, 'bucket', center(p), filled))
    // 그래도 안 되면 물로 들어가서 뜬다. 다른 물을 찾아가면 몇 분이 든다
    if (!filled() && await attempt(goTo(ctx, new goals.GoalBlock(water.x, water.y, water.z), 8000, 'combat'))) for (const p of inSight().slice(0, 3)) if (!filled()) await attempt(useBucket(ctx, 'bucket', center(p), filled))
    if (!filled()) throw new SkillFailed('물을 뜨지 못함')
  } catch (err) {
    if (err instanceof SkillFailed) ctx.memory.ban(water)
    throw err
  }
  // 물가에서는 굴을 팔 수 없어 바로 다음 일이 막히므로 마른 곳으로 나온다
  const dry = nearestStandable(bot, 12, (p) => !findNear(ctx, p, 2))
  if (dry) await attempt(goTo(ctx, new goals.GoalBlock(dry.x, dry.y, dry.z), 15_000))
  return true
}

function findNear(ctx: Ctx, p: Vec3, r: number): boolean {
  for (let x = -r; x <= r; x++) for (let y = -1; y <= r; y++) for (let z = -r; z <= r; z++) if (isLiquid(at(ctx.bot, p.offset(x, y, z)))) return true
  return false
}

/** 물을 붓고 들어앉을 수 있는가 */
export const canPuddle = ({ bot }: Ctx) => dimensionOf(bot) !== 'the_nether' && bot.entity.onGround && count(bot, 'water_bucket') > 0 &&
  isAir(at(bot, feet(bot))) && isSolid(at(bot, feet(bot).offset(0, -1, 0)))
const PUDDLE_MS = 25_000
/** 발밑에 물을 붓고 그 안에 선다. 엔더맨은 물에 닿으면 다치고 달아나므로 다가오지 못한다. 가라앉으면 물을 도로 담는다. */
export async function puddle(ctx: Ctx, over: () => boolean, strike: () => Promise<void>) {
  const { bot } = ctx
  const cell = feet(bot)
  // 다리 위에서는 흐르는 물이 몸을 옆으로 떠민다. 웅크리면 가장자리를 넘지 않는다
  const ledge = [-1, 0, 1].some((x) => [-1, 0, 1].some((z) => ![1, 2].some((y) => isSolid(at(bot, cell.offset(x, -y, z))))))
  try {
    if (ledge) { bot.clearControlStates(); bot.setControlState('sneak', true); await ctx.sleep(100) }
    await pourWater(ctx, cell)
    ctx.log.event('puddle', { pos: cell, ledge }, '물을 붓고 엔더맨을 막음')
    try {
      for (const end = Date.now() + PUDDLE_MS; Date.now() < end && !over();) { ctx.check(); ctx.progress(); await strike(); await ctx.sleep(50) }
    } finally { scoopLater(bot, cell) }
    for (let t = 0; t < 30 && !count(bot, 'water_bucket'); t++) await ctx.sleep(50)
    for (let t = 0; ledge && t < 60 && [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => isLiquid(at(bot, cell.offset(x, 0, z)))); t++) await ctx.sleep(50)
  } finally { bot.setControlState('sneak', false) }
}

/** 단단한 바닥 위의 빈칸에 물을 붓는다. */
export const pourWater = (ctx: Ctx, cell: Vec3) =>
  useBucket(ctx, 'water_bucket', cell.offset(0.5, 0, 0.5), () => at(ctx.bot, cell)?.name === 'water')
