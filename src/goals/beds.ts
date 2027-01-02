import type { Entity } from 'prismarine-entity'
import { BABY, WOOL, meta } from '../core/compat.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { BEDS, bedCount, woodUnits } from '../core/planner.ts'
import { pickup } from '../skills/blocks.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { hunt } from '../skills/hunt.ts'
import { count, dropJunk, equip, find, snapshot } from '../skills/inventory.ts'
import { distance, goNear, leaveIsle } from '../skills/move.ts'
import { smelt } from '../skills/smelt.ts'
import { getWood } from './getWood.ts'
import { wander } from './stronghold.ts'
import { ensureSurface } from './surface.ts'

const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
/** 침대 없이 엔드에 들어가면 드래곤을 거의 못 이긴다. 셋이 안 되면 바다를 건너서라도 더 찾는다 */
const MAX_EXPLORE = 12, BARE_EXPLORE = 40, FEW_BEDS = 3
const wool = (ctx: Ctx, color: string) => count(ctx.bot, `${color}_wool`)
const isWool = (n: string) => n.endsWith('_wool')

/** 엔드에서 터뜨릴 침대를 마련한다. 가위가 있으면 양 한 마리에서 양털이 평균 두 개 나오고, 없으면 잡아서 하나씩 얻는다. */
export async function beds(ctx: Ctx) {
  const { bot, memory, log } = ctx
  // 양이 드문 데서 여섯 개를 고집하면 20분도 쓴다. 네 번만 제대로 터져도 드래곤이 죽으므로 갈수록 적게 바란다
  const since = memory.bedsSince ??= Date.now()
  const arrived = () => !!memory.stronghold && Math.hypot(memory.stronghold.x - bot.entity.position.x, memory.stronghold.z - bot.entity.position.z) < 150
  const enough = () => {
    const have = bedCount(snapshot(bot)), spent = Date.now() - since
    return have >= BEDS || (spent > 4 * 60_000 && have >= 4) || (spent > 7 * 60_000 && have >= 3) || (have >= 3 && arrived())
  }
  await weave(ctx)
  await shears(ctx)
  await ensureSurface(ctx)
  for (let explored = 0; !enough() && explored < (bedCount(snapshot(bot)) < FEW_BEDS ? BARE_EXPLORE : MAX_EXPLORE);) {
    await dropJunk(ctx)
    const sheep = findSheep(ctx)
    if (!sheep) { if (!(await leaveIsle(ctx))) await wander(ctx); explored++; continue }
    if (!(await attempt(find(bot, 'shears') ? shear(ctx, sheep) : hunt(ctx, sheep)))) memory.ban(`prey${sheep.id}`, 120_000)
  }
  // 양털만 모이고 나무가 없으면 침대가 되지 않아 이 단계를 헛돈다
  const makeable = COLORS.reduce((n, color) => n + Math.floor(wool(ctx, color) / 3), 0)
  if (makeable) await attempt(getWood(ctx, makeable * 3 + 4))
  await sew(ctx)
  const have = count(bot, (n) => n.endsWith('_bed'))
  log.event('beds', { have }, `침대 ${have}개`)
  if (have >= BEDS) memory.bedsReady = true
  if (have < BEDS) memory.deferred.set('BEDS', Date.now() + 60 * 60_000)
}

/** 피글린에게 받은 실 넷이 양털 하나다. 활시위 셋은 남긴다 */
async function weave(ctx: Ctx) {
  const spare = () => count(ctx.bot, 'string') - (find(ctx.bot, 'bow') ? 0 : 3)
  for (let n = 0; n < BEDS * 3 && spare() >= 4; n++) if (!(await attempt(craft(ctx, 'white_wool')))) break
}

async function sew(ctx: Ctx) {
  for (const color of COLORS) while (wool(ctx, color) >= 3) if (!(await attempt(craft(ctx, `${color}_bed`)))) break
  await reclaimStations(ctx)
}

const ROADSIDE = 24
/** 모자란 침대를 가는 길에 보이는 양으로 채운다 */
export async function bedsOnTheWay(ctx: Ctx) {
  const { bot, memory } = ctx
  for (let n = 0; n < 4 && bedCount(snapshot(bot)) < BEDS; n++) {
    const sheep = findSheep(ctx)
    if (!sheep || distance(bot, sheep.position) > ROADSIDE) break
    if (!(await attempt(find(bot, 'shears') ? shear(ctx, sheep) : hunt(ctx, sheep)))) memory.ban(`prey${sheep.id}`, 120_000)
  }
  if (COLORS.some((color) => wool(ctx, color) >= 3) && woodUnits(snapshot(bot)) >= 7) await attempt(sew(ctx))
}

/** 남는 철이 있을 때만 만든다 */
async function shears(ctx: Ctx) {
  const { bot } = ctx
  if (find(bot, 'shears') || count(bot, 'iron_ingot') + count(bot, 'raw_iron') < 2) return
  await attempt((async () => {
    if (count(bot, 'iron_ingot') < 2) await smelt(ctx, 'raw_iron', 2)
    await craft(ctx, 'shears')
    await reclaimStations(ctx)
  })())
}

/** 양의 메타데이터: 아래 4비트가 색, 다음 비트가 이미 깎였는지 */
const fleece = (ctx: Ctx, e: Entity): { color: string; shorn: boolean } => {
  const v = Number(meta(e, WOOL) ?? 0)
  return { color: COLORS[v & 15], shorn: (v & 16) !== 0 }
}

function findSheep(ctx: Ctx): Entity | undefined {
  const { bot, memory } = ctx
  // 침대 하나에는 같은 색 세 개가 든다. 이미 모으던 색을 먼저 고른다
  const cost = (e: Entity) => distance(bot, e.position) - 8 * (wool(ctx, fleece(ctx, e).color) % 3)
  return Object.values(bot.entities)
    .filter((e) => e.name === 'sheep' && e.isValid && !memory.banned(`prey${e.id}`) && !fleece(ctx, e).shorn && meta(e, BABY) !== true)
    .sort((a, b) => cost(a) - cost(b))[0]
}

async function shear(ctx: Ctx, sheep: Entity) {
  const { bot } = ctx
  for (let i = 0; i < 4 && distance(bot, sheep.position) > 3; i++) await goNear(ctx, sheep.position.floored(), 2, 20_000)
  await equip(ctx, find(bot, 'shears')!)
  await ctx.guard(bot.activateEntity(sheep), 3000, '양털 깎기')
  await ctx.sleep(400)
  await pickup(ctx, 5, isWool, 5000)
  ctx.memory.ban(`prey${sheep.id}`, 5 * 60_000)
}
