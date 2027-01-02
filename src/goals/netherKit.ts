import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, findStationSpot, inReach, pickup, placeAt } from '../skills/blocks.ts'
import { fillBucket, findWater } from '../skills/bucket.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { approachOre, findBlocks } from '../skills/gather.ts'
import { count, snapshot } from '../skills/inventory.ts'
import { ARROWS } from '../core/planner.ts'
import { explore, goals, goTo } from '../skills/move.ts'
import { smelt } from '../skills/smelt.ts'
import { tunnelAlong, tunnelTo } from '../skills/tunnel.ts'
import { DIRS, feet, exposed, at, isNight, reachesSky } from '../skills/world.ts'
import { ensureSurface } from './surface.ts'

/** 화살 열두 발 몫 */
const ARROW_FLINT = Math.ceil(ARROWS / 4)

/** 네더 준비물: 부싯돌과 부시, 물 양동이 */
export async function netherKit(ctx: Ctx) {
  const { bot } = ctx
  if (!count(bot, 'flint_and_steel')) {
    // 화살촉까지 여기서 챙긴다. 엔드에 가기 직전에는 자갈을 찾아 헤매느라 몇 배가 든다
    if (!count(bot, 'flint')) await getFlint(ctx, snapshot(bot).route === 'speedrun' ? 1 + ARROW_FLINT : 1)
    if (!count(bot, 'iron_ingot')) await smelt(ctx, 'raw_iron', 1)
    await craft(ctx, 'flint_and_steel')
    await reclaimStations(ctx)
  }
  if (!count(bot, 'water_bucket')) await seek(ctx, '물', () => !!findWater(ctx), () => fillBucket(ctx), () => goToKnownWater(ctx), true)
}

const SPARE_GRAVEL = 4
/** 자갈 하나를 놓고 캐기를 되풀이한다. 캘 때마다 10% 확률로 부싯돌이 나온다. */
export async function getFlint(ctx: Ctx, n = 1) {
  const { bot, memory } = ctx
  const nearest = () => findBlocks(ctx, ['gravel'], 48, (p) => !memory.dangerous(p) && exposed(bot, p))[0]
  await seek(ctx, '자갈', () => !!nearest(), async () => {
    if (count(bot, 'gravel')) return true
    const gravel = nearest()
    if (!gravel) return false
    if (!(await approachOre(ctx, gravel, isNight(bot)))) { memory.ban(gravel); return false }
    await dig(ctx, gravel)
    // 부싯돌이 나오면 자갈은 사라진다. 나중에 화살 만들 몫까지 바로 옆의 것을 몇 개 더 챙긴다
    for (const p of findBlocks(ctx, ['gravel'], 5, (q) => exposed(bot, q) && inReach(ctx, q)).slice(0, SPARE_GRAVEL)) await attempt(dig(ctx, p))
    await pickup(ctx, 5, (n) => n === 'gravel' || n === 'flint', 5000)
    return count(bot, 'gravel') + count(bot, 'flint') > 0
  })
  for (let i = 0; i < 80 * n && count(bot, 'flint') < n; i++) {
    if (!count(bot, 'gravel')) throw new SkillFailed('자갈이 떨어짐')
    const spot = await findStationSpot(ctx)
    await placeAt(ctx, spot, 'gravel')
    if (at(bot, spot)?.name === 'gravel') await dig(ctx, spot)
    await pickup(ctx, 4, (n) => n === 'gravel' || n === 'flint', 3000)
  }
}

const RECALL_RANGE = 160

/** 전에 본 물이 있으면 그리로 간다. 밤에는 땅속으로, 낮에는 올라가서 걸어간다. 갈 곳이 없으면 false. */
async function goToKnownWater(ctx: Ctx): Promise<boolean> {
  const { bot, memory } = ctx
  const flat = (w: Vec3) => Math.hypot(w.x - bot.entity.position.x, w.z - bot.entity.position.z)
  const water = memory.knownWater(bot.entity.position)
  if (!water || flat(water) > RECALL_RANGE) return false
  ctx.log.event('water', { pos: water }, `전에 본 물로 이동 @ ${water} (${Math.round(flat(water))}칸)`)
  const seen = () => !!findWater(ctx)
  const d = water.minus(bot.entity.position)
  memory.mineHeading = DIRS.reduce((best, v, i) => (v.dot(d) > DIRS[best].dot(d) ? i : best), 0)
  if (!isNight(bot)) await attempt(ensureSurface(ctx, seen))
  if (isNight(bot)) {
    // 지상의 물로 비스듬히 올라가면 도중에 자꾸 바깥으로 나와 숨기를 되풀이한다. 땅속으로 물 밑까지 간 다음 올라간다
    const below = new Vec3(water.x, Math.min(water.y, NIGHT_SEARCH_Y), water.z)
    if (water.y > below.y && flat(water) > 12) await attempt(tunnelTo(ctx, below, 6, { maxSteps: 220, onStep: () => flat(water) < 8 || !isNight(bot) }))
    await attempt(tunnelTo(ctx, water, 3, { maxSteps: 220, onStep: seen }))
  } else for (let leg = 0; leg < 10 && !seen() && flat(water) > 6; leg++) {
    const p = bot.entity.position
    const k = Math.min(1, 32 / flat(water))
    if (!(await attempt(goTo(ctx, new goals.GoalNearXZ(p.x + (water.x - p.x) * k, p.z + (water.z - p.z) * k, 4), 40_000)))) break
  }
  // 한 번 가 봤으면 성패와 관계없이 같은 곳으로 되돌아가지 않는다
  memory.ban(water, 10 * 60_000)
  return seen()
}

/** 물과 자갈은 얕은 땅속에 많다. 지상은 아니어서 밤에도 안전하다. */
const NIGHT_SEARCH_Y = 35

/** 얻을 때까지 지상을 돌아다닌다. 땅속에서 올라가는 도중에 보이면 거기서 멈추고, 밤에는 땅속만 뒤진다. */
async function seek(ctx: Ctx, what: string, visible: () => boolean, take: () => Promise<boolean>, recall: () => Promise<boolean> = async () => false, toWater = false) {
  for (let i = 0; i < 10; i++) {
    // 굴을 파다 곡괭이가 부러졌으면 도구 단계로 돌아가야 한다. 여기서 계속하면 맨손으로 판다
    if (!count(ctx.bot, (n) => n.endsWith('_pickaxe'))) throw new SkillFailed('곡괭이 없음')
    let found = false
    await attempt((async () => { found = await take() })())
    if (found) return
    if (await recall()) continue
    if (isNight(ctx.bot)) await tunnelAlong(ctx, 24, () => (feet(ctx.bot).y < NIGHT_SEARCH_Y ? 1 : 0), visible)
    else if (!reachesSky(ctx.bot)) await ensureSurface(ctx, visible)
    else await explore(ctx, 1, toWater)
  }
  throw new SkillFailed(`${what}을(를) 찾지 못함`)
}
