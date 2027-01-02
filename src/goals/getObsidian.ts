import { dropName } from '../core/compat.ts'
import type { Vec3 } from 'vec3'
import { castPortal } from './castPortal.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { PORTAL_OBSIDIAN } from '../core/planner.ts'
import { dig, inReach, pickup, placeFiller, safeToOpen } from '../skills/blocks.ts'
import { fillBucket, findLavaPool, isSource, pourWater } from '../skills/bucket.ts'
import { diamondDepth, findBlocks, SCULK_RADIUS, steerFromSculk } from '../skills/gather.ts'
import { count, dropJunk, equipToolFor } from '../skills/inventory.ts'
import { goals, goTo, holdPosition, nearestStandable, setLavaside, swimTo } from '../skills/move.ts'
import { tunnelAlong, tunnelTo } from '../skills/tunnel.ts'
import { DIRS, FACES, HARMFUL, at, feet, isAir, isLava, isLiquid, isPassable, isSolid, touchesLava } from '../skills/world.ts'

/** 흑요석을 이만큼 캐 두었으면 마저 캔다 */
const CAST_BELOW = 6
/** 이보다 작은 용암 웅덩이는 한 번 부어도 흑요석이 모자란다 */
const MIN_POOL = 8
const LAVA_RECALL = 160, POOL_RANGE = 112

/** 용암 호숫가에 물을 부어 굳힌 뒤 흑요석을 캔다. 물을 틀어 둔 채 캐야 아래층 용암도 굳고 떨어진 흑요석이 타지 않는다. */
export async function getObsidian(ctx: Ctx) {
  const { bot, memory } = ctx
  const buckets = count(bot, 'bucket') + count(bot, 'water_bucket') + count(bot, 'lava_bucket')
  // 양동이가 둘이면 캐지 않고 포탈을 그 자리에서 굳힌다. 캐서 쓰는 것의 절반도 걸리지 않는다
  if (buckets >= 2 && (memory.castSite || (count(bot, 'water_bucket') && count(bot, 'obsidian') < CAST_BELOW && !memory.banned('cast')))) {
    const before = Date.now()
    if (await attempt(castPortal(ctx).then((site) => { memory.portal = site }))) return
    if (!memory.castSite && Date.now() - before > 1000) { memory.ban('cast', 5 * 60_000); memory.deferred.delete('DIAMOND_TOOLS') }
    return
  }
  setLavaside(ctx.bot, true)
  try { await work(ctx) } finally { setLavaside(ctx.bot, false) }
}

const MAX_PER_BLOCK_MS = 40_000
const SLOWEST_DIG_MS = 20_000
/** 흑요석 칸마다 처음 캐러 간 시각 */
const firstTry = new Map<string, number>()

/** 물을 부어 둔 채 이 단계를 새로 시작한 시각들. 짧은 사이에 쌓이면 물에 떠서 나가기만 되풀이하는 것이다 */
let restarts: number[] = []
const RESTARTS = 5, RESTART_WINDOW = 60_000

async function work(ctx: Ctx) {
  const { bot, memory } = ctx
  if (memory.waterPoured) restarts = [...restarts.filter((t) => Date.now() - t < RESTART_WINDOW), Date.now()]
  if (restarts.length >= RESTARTS) {
    restarts = []
    memory.divingUntil = Date.now() + 12_000 // 물을 뜨러 가는 동안은 끊기지 않게 한다
    ctx.log.event('obsidian', {}, '물이 깊어 부은 물을 걷음')
    try { if (await attempt(fillBucket(ctx))) await ctx.sleep(4000) } finally { memory.divingUntil = 0 }
  }
  const enough = () => count(bot, 'obsidian') + memory.obsidianPlaced >= PORTAL_OBSIDIAN
  for (let misses = 0; !enough();) {
    await dropJunk(ctx) // 가방이 차 있으면 캔 흑요석을 줍지 못한다
    if (!count(bot, (n) => n === 'diamond_pickaxe' || n === 'netherite_pickaxe')) throw new SkillFailed('다이아 곡괭이 없음')
    const block = nextObsidian(ctx)
    if (block) {
      // 물에서 나가기가 자꾸 끼어들면 실패로도 세지지 않아 같은 칸만 되풀이한다
      const key = String(block)
      if (!firstTry.has(key)) firstTry.set(key, Date.now())
      if (Date.now() - firstTry.get(key)! > MAX_PER_BLOCK_MS) { firstTry.delete(key); memory.ban(block, 600_000); continue }
      if (!(await attempt(mineObsidian(ctx, block)))) { memory.ban(block, 60_000); misses++ }
      if (misses >= 8) throw new SkillFailed('흑요석에 접근하지 못함')
      // 물이 깊게 고여 자꾸 잠기면 물을 걷고 다른 물가에서 다시 붓는다
      if (misses === 4) { misses++; await attempt(fillBucket(ctx)); await ctx.sleep(4000) }
      continue
    }
    memory.waterPoured = false
    // 부어 둔 물을 도로 떠야 다음 용암에 또 쓸 수 있다. 못 뜨면 준비물 단계가 새 물을 찾는다
    if (!count(bot, 'water_bucket') && !(await attempt(fillBucket(ctx)) && count(bot, 'water_bucket'))) return
    const bank = findBank(ctx)
    if (bank) {
      if (!(await attempt(flood(ctx, bank)))) memory.ban(`bank${bank.pour}`, 300_000)
      continue
    }
    await seekLava(ctx)
  }
  // 용암가를 떠날 때 물이 있어야 불이 붙어도 끌 수 있다
  if (memory.waterPoured && !count(bot, 'water_bucket')) await attempt(fillBucket(ctx))
}

/** 전에 본 용암으로 가거나, 용암이 흔한 깊이까지 내려가 굴을 판다 */
export async function seekLava(ctx: Ctx) {
  const { bot, memory } = ctx
  // 기록을 잴 때는 무작정 파 나가지 않고, 읽어 둔 청크에서 가장 가까운 용암 호수로 곧장 간다
  const far = ctx.config.route === 'speedrun' && !memory.knownLava(bot.entity.position) ? findLavaPool(ctx, POOL_RANGE) : undefined
  if (far) memory.noteLava(far)
  const seen = memory.knownLava(bot.entity.position)
  if (seen && Math.hypot(seen.x - bot.entity.position.x, seen.z - bot.entity.position.z) < LAVA_RECALL) {
    ctx.log.event('lava', { pos: seen }, `전에 본 용암으로 이동 @ ${seen}`)
    const from = bot.entity.position.clone()
    memory.ban(seen, 600_000) // 한 번 가 봤으면 같은 곳으로 되돌아가지 않는다
    await attempt(tunnelTo(ctx, seen.offset(0, 1, 0), 4, { maxSteps: 220, onStep: () => !!findBank(ctx) }))
    if (bot.entity.position.distanceTo(from) < 5) memory.ban(seen, 60_000) // 출발도 못 했으면 잠시 뒤 다시 해 본다
    return
  }
  // 물을 뜬 물가에 잠긴 채로는 어느 쪽으로도 파지 못한다. 마른 데로 나와서 내려간다
  if (DIRS.some((d) => isLiquid(at(bot, feet(bot).plus(d)))) || isLiquid(at(bot, feet(bot)))) {
    const dry = nearestStandable(bot, 24, (p) => [-2, 0, 2].every((x) => [-2, 0, 2].every((z) => [0, -1, -2].every((y) => !isLiquid(at(bot, p.offset(x, y, z)))))))
    if (dry) await attempt(goTo(ctx, new goals.GoalBlock(dry.x, dry.y, dry.z), 20_000))
  }
  steerFromSculk(ctx)
  const depth = diamondDepth(bot)
  await tunnelAlong(ctx, 24, () => (feet(bot).y > depth + 1 ? -1 : feet(bot).y < depth - 1 ? 1 : 0), () => !!findBank(ctx))
}

/** 물에 잠겨 있어 안전하게 캘 수 있는 가장 가까운 흑요석 */
function nextObsidian(ctx: Ctx): Vec3 | undefined {
  const { bot } = ctx
  const found = findBlocks(ctx, ['obsidian'], 12, (p) =>
    p.distanceTo(bot.entity.position) < 8 && FACES.some((f) => f.y >= 0 && at(bot, p.plus(f))?.name === 'water') &&
    (inHole(ctx, p) || !DIRS.some((d) => isLava(at(bot, p.plus(d))))))
  // 밑이 용암이면 떨어진 흑요석이 타 버리기 쉬우므로 밑이 막힌 것부터 캔다
  return found.find((p) => !isLava(at(bot, p.offset(0, -1, 0)))) ?? found[0]
}

/** 윗겹을 캔 구멍으로 물이 흘러들어 굳은 아랫겹인가. 위에서 물이 먼저 내려오므로 옆이 용암이어도 떨어진 것이 타지 않는다. */
const inHole = ({ bot, memory }: Ctx, p: Vec3) => !!memory.floodStand && p.y < memory.floodStand.y - 1 && at(bot, p.offset(0, 1, 0))?.name === 'water'

async function mineObsidian(ctx: Ctx, p: Vec3) {
  const { bot, memory } = ctx
  // 길찾기가 물길에 발판을 놓으면 물이 끊기므로, 여기서는 블록을 놓지 않는 이동만 쓴다('combat')
  // 머리가 물에 잠기면 5배 느려지므로 물을 부은 마른 자리로 돌아가서 캔다
  const submerged = () => isLiquid(at(bot, bot.entity.position.offset(0, 1.62, 0).floored()))
  if (memory.floodStand && submerged() && feet(bot).y < memory.floodStand.y) await fillUnderfoot(ctx)
  if (memory.floodStand && (submerged() || !inReach(ctx, p))) await attempt(goTo(ctx, new goals.GoalBlock(memory.floodStand.x, memory.floodStand.y, memory.floodStand.z), 8000, 'combat'))
  const dry = submerged() && nearestStandable(bot, 8)
  if (dry) await swimTo(ctx, dry)
  for (const mode of ['combat', 'travel'] as const) { // 막혀 있으면 어쩔 수 없이 파거나 놓으며 간다
    if (!inReach(ctx, p)) await attempt(goTo(ctx, new goals.GoalNear(p.x, p.y, p.z, 2), 10_000, mode))
  }
  if (!inReach(ctx, p)) throw new SkillFailed('흑요석에 손이 닿지 않음')
  await fenceLava(ctx)
  bot.clearControlStates() // 길찾기가 물에서 누르던 점프가 남아 있으면 계속 떠 있게 된다
  // 물살에 떠 있는 채로 캐기 시작하면 공중 채굴로 계산돼 5배 느리다
  const release = holdPosition(bot)
  try {
    for (let i = 0; i < 40 && !bot.entity.onGround; i++) await ctx.sleep(50)
    const block = at(bot, p)
    // 머리까지 잠기면 한 칸에 1분, 떠 있기까지 하면 4분이 걸린다
    if (block && submerged()) { await equipToolFor(ctx, block); if (bot.digTime(block) > SLOWEST_DIG_MS) throw new SkillFailed('물에 잠겨 캘 수 없음') }
    await dig(ctx, p)
  } finally { release() }
  await ctx.sleep(100)
  if (at(bot, p)?.name === 'obsidian') throw new SkillFailed('서버가 채굴을 받아들이지 않음')
  const below = p.offset(0, -1, 0)
  if (isLava(at(bot, below))) {
    // 두 겹 이상인 호수. 구멍을 열어 둬야 물이 내려가 아랫겹도 흑요석으로 굳는다
    for (let t = 0; t < 40 && isLava(at(bot, below)); t++) await ctx.sleep(50)
  } else {
    // 구덩이에 빠지면 머리가 잠겨 다음 채굴이 5배 느려지므로 바로 메운다. 떨어진 아이템은 위로 밀려 나온다
    const lower = memory.floodStand && p.y < memory.floodStand.y - 1
    if (lower) await ctx.sleep(800)
    await attempt(placeFiller(ctx, p))
    if (lower) await attempt(placeFiller(ctx, p.offset(0, 1, 0)))
  }
  await ctx.sleep(300)
  // 떨어진 흑요석은 물살을 타고 떠내려가므로 넓게 찾는다
  await openCeiling(ctx)
  await pickup(ctx, 9, (n) => n === 'obsidian', 5000, 'combat')
  await fenceLava(ctx)
  const have = count(bot, 'obsidian')
  ctx.log.event('obsidian', { have }, `흑요석 ${have}/${PORTAL_OBSIDIAN}`)
}

/** 캐낸 구덩이에 빠져 물에 잠겼으면, 떠오른 틈에 발밑을 메워 딛고 선다. */
async function fillUnderfoot(ctx: Ctx) {
  const { bot } = ctx
  const pit = feet(bot)
  const jump = setInterval(() => bot.setControlState('jump', true), 50)
  try {
    for (let t = 0; t < 40; t++) {
      await ctx.sleep(50)
      if (bot.entity.position.y >= pit.y + 1 && await attempt(ctx.guard(placeFiller(ctx, pit), 1500, '발밑 메우기'))) return
    }
  } finally { clearInterval(jump); bot.setControlState('jump', false) }
}

/** 물살은 용암 쪽으로 흐른다. 서 있는 자리와 바로 옆의 드러난 용암을 덮어, 밀리거나 미끄러져도 빠지지 않게 한다. */
async function fenceLava(ctx: Ctx) {
  const { bot } = ctx
  const f = feet(bot)
  const cells: Vec3[] = []
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (const y of [0, -1]) {
    const p = f.offset(x, y, z)
    if (isLava(at(bot, p)) && !isSolid(at(bot, p.offset(0, 1, 0)))) cells.push(p)
  }
  cells.sort((a, b) => a.distanceTo(f) - b.distanceTo(f))
  for (const p of cells.slice(0, 8)) if (isLava(at(bot, p)) && inReach(ctx, p)) await attempt(ctx.guard(placeFiller(ctx, p), 1500, '용암 덮기'))
}

/** 흑요석이 천장이 한 칸인 틈으로 떠내려가면 들어갈 수 없으므로, 거기까지 가는 길의 머리 높이를 튼다. */
async function openCeiling(ctx: Ctx) {
  const { bot } = ctx
  const drop = Object.values(bot.entities).find((e) => e.name === 'item' && dropName(e) === 'obsidian' && e.position.distanceTo(bot.entity.position) < 6)
  if (!drop) return
  const from = feet(bot).offset(0.5, 0, 0.5)
  const way = drop.position.minus(from)
  way.y = 0
  const steps = Math.ceil(way.norm() * 2)
  for (let i = 0; i <= steps; i++) {
    const p = from.plus(way.scaled(i / Math.max(1, steps))).floored().offset(0, 1, 0)
    if (isSolid(at(bot, p)) && !touchesLava(bot, p) && inReach(ctx, p)) await attempt(dig(ctx, p))
  }
}

interface Bank { stand: Vec3; pour: Vec3 }

/** 용암 호숫가에서 물을 부을 칸과 그 뒤에 설 칸 */
export function findBank(ctx: Ctx, minPool = MIN_POOL): Bank | undefined {
  const { bot, memory } = ctx
  const surface = findBlocks(ctx, ['lava'], 40, (p) => isSource(ctx, p, 'lava') && isAir(at(bot, p.offset(0, 1, 0))), 600)
  const shriekers = surface.length ? findBlocks(ctx, ['sculk_shrieker'], 40) : []
  const key = new Set(surface.map(String))
  const floorOk = (p: Vec3) => { const b = at(bot, p); return isSolid(b) && !HARMFUL.has(b!.name) && !/sand|gravel/.test(b!.name) }
  const open = (p: Vec3) => isPassable(at(bot, p)) || safeToOpen(ctx, p)
  for (const lava of surface) {
    if (memory.dangerous(lava) || shriekers.some((q) => q.distanceTo(lava) < SCULK_RADIUS)) continue
    for (const d of DIRS) {
      const pour = lava.minus(d).offset(0, 1, 0)
      const stand = pour.minus(d)
      if (memory.banned(`bank${pour}`)) continue
      if (![pour, stand].every((c) => floorOk(c.offset(0, -1, 0)) && open(c) && open(c.offset(0, 1, 0)))) continue
      let size = 0
      for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) if (key.has(String(lava.offset(x, 0, z)))) size++
      if (size >= minPool) return { stand, pour }
    }
  }
}

async function flood(ctx: Ctx, { stand, pour }: Bank) {
  const { bot, memory } = ctx
  if (!feet(bot).equals(stand) && !(await attempt(goTo(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), 40_000)))) {
    await tunnelTo(ctx, stand, 0, { maxSteps: 90 })
  }
  for (const c of [pour.offset(0, 1, 0), pour]) if (!isLiquid(at(bot, c))) await dig(ctx, c)
  // 붓는 순간 물 양동이가 없어지므로, 준비물 단계로 되돌아가지 않게 먼저 표시한다
  memory.waterPoured = true
  memory.floodStand = stand
  memory.floodPour = pour
  await pourWater(ctx, pour)
  ctx.log.event('obsidian', { pos: pour }, '용암에 물을 부음')
  ctx.progress()
  await ctx.sleep(3000) // 물이 7칸까지 퍼지는 시간
}
