import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { wearGoldBoots } from '../skills/boots.ts'
import { CLICKABLE, dig, placeAt, placeFiller, safeToOpen } from '../skills/blocks.ts'
import { isHostile } from '../skills/combat.ts'
import { equip, find } from '../skills/inventory.ts'
import { goals, goTo, stepTo } from '../skills/move.ts'
import { routeTo } from '../skills/route.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { DIRS, at, dimensionOf, feet, isAir, isLava, isPassable, isSolid, touchesLava } from '../skills/world.ts'

/** 흑요석을 캔 용암 호수에서 벗어난 자리까지 찾는다 */
const SITE_RANGE = 12

export interface Site { origin: Vec3; dir: Vec3 }

/** 틀이 뻗는 방향의 앞쪽. 봇은 여기 서서 짓고 들어간다. */
const front = (dir: Vec3) => new Vec3(-dir.z, 0, dir.x)
export const cell = ({ origin, dir }: Site, across: number, up: number, depth = 0) =>
  origin.plus(dir.scaled(across)).plus(front(dir).scaled(depth)).offset(0, up, 0)

/** 놓는 순서대로. 모서리는 흑요석 대신 잡석으로 받친다. */
export function framePlan(site: Site): { pos: Vec3; obsidian: boolean }[] {
  const c = (across: number, up: number, obsidian: boolean) => ({ pos: cell(site, across, up), obsidian })
  return [
    c(0, 0, false), c(3, 0, false), c(1, 0, true), c(2, 0, true),
    ...[1, 2, 3].flatMap((up) => [c(0, up, true), c(3, up, true)]),
    c(0, 4, false), c(3, 4, false), c(1, 4, true), c(2, 4, true),
  ]
}

/** 포탈을 짓고 불을 붙여 네더로 들어간다. */
export async function enterNether(ctx: Ctx) {
  await usePortal(ctx, 'the_nether')
  ctx.memory.salvage = true
}

/** 네더에서 나가는 포탈을 지상의 포탈과 헷갈리지 않게, 짓던 자리를 차원이 바뀌면 잊는다. */
export async function usePortal(ctx: Ctx, dest: string) {
  const { bot, memory } = ctx
  const lit = () => !!memory.portal && at(bot, cell(memory.portal, 1, 1))?.name === 'nether_portal'
  if (!lit()) {
    if (memory.portal && !(await attempt(approach(ctx, memory.portal)))) { memory.portal = null; memory.obsidianPlaced = 0; return }
    if (!memory.portal) {
      const site = findSite(ctx)
      if (!site) throw new SkillFailed('포탈을 지을 자리가 없음')
      await approach(ctx, site)
      memory.portal = site
      ctx.log.event('portal', { pos: site.origin }, `포탈 짓기 시작 @ ${site.origin}`)
    }
    // 굳혀 만든 틀은 모서리가 비어 있어도 그대로 불이 붙는다
    if (!framed(ctx, memory.portal)) await build(ctx, memory.portal)
    await light(ctx, memory.portal, lit)
  } else await approach(ctx, memory.portal!)

  if (dest === 'the_nether') await wearGoldBoots(ctx)
  const site = memory.portal!
  await attempt(stepTo(ctx, cell(site, 1, 0, 1)))
  await attempt(stepTo(ctx, cell(site, 1, 1)))
  for (let t = 0; t < 40 && dimensionOf(bot) !== dest; t++) { ctx.progress(); await ctx.sleep(250) }
  if (dimensionOf(bot) !== dest) throw new SkillFailed('포탈에 들어가지 못함')

  for (let t = 0; t < 40 && !at(bot, feet(bot)); t++) { ctx.progress(); await ctx.sleep(250) }
  await ctx.sleep(1000)
}

async function approach(ctx: Ctx, site: Site) {
  const stand = cell(site, 1, 0, 2)
  if (feet(ctx.bot).equals(stand)) return
  // 물을 부은 호숫가에서는 길찾기가 답을 못 내고 시간만 쓴다. 가까우면 금방 포기하고 파서 간다
  const near = stand.distanceTo(ctx.bot.entity.position) < 20
  if (await attempt(goTo(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), near ? 8000 : 40_000))) return
  if (dimensionOf(ctx.bot) === 'the_nether' && near && await attempt(routeTo(ctx, stand, undefined, 3))) return
  await tunnelTo(ctx, stand, 0, { maxSteps: 60 })
}

/** 틀 4x5와 그 앞 두 칸이 들어갈 자리를 덜 파도 되는 순으로 고른다. */
function findSite(ctx: Ctx): Site | undefined {
  const { bot } = ctx
  const from = feet(bot)
  // 블레이즈가 보는 데서 지으면 짓는 내내 맞는다. 그때는 파는 수고가 들어도 바위 속이 낫다
  const watched = dimensionOf(bot) === 'the_nether' && Object.values(bot.entities).some((e) => e.isValid && isHostile(e) && e.position.distanceTo(from.offset(0.5, 0, 0.5)) < 32)
  let best: Site | undefined
  let bestCost = Infinity
  for (let y = -5; y <= 2; y++) for (let x = -SITE_RANGE; x <= SITE_RANGE; x++) for (let z = -SITE_RANGE; z <= SITE_RANGE; z++) for (const dir of DIRS) {
    const site = { origin: from.offset(x, y, z), dir }
    let cost = site.origin.distanceTo(from) * 2
    for (let across = 0; across < 4 && cost < bestCost; across++) for (let depth = 0; depth < 3; depth++) {
      const floor = cell(site, across, -1, depth)
      if (isLava(at(bot, floor)) || touchesLava(bot, floor)) cost = Infinity // 용암가에서 짓다 미끄러지면 흑요석까지 잃는다
      if (!isSolid(at(bot, floor))) cost += 4
      for (let up = 0; up < 5; up++) {
        const p = cell(site, across, up, depth)
        if (isPassable(at(bot, p))) { cost = touchesLava(bot, p) ? Infinity : cost + (watched ? 1.5 : 0); continue }
        cost += at(bot, p)?.diggable && at(bot, p)!.name !== 'spawner' && safeToOpen(ctx, p) ? 1 : Infinity // 네더 천장의 기반암은 캘 수 없다
      }
    }
    if (cost < bestCost) { best = site; bestCost = cost }
  }
  return best
}

const framed = ({ bot }: Ctx, site: Site) => framePlan(site).every((f) => !f.obsidian || at(bot, f.pos)?.name === 'obsidian') &&
  [1, 2].every((across) => [1, 2, 3].every((up) => isAir(at(bot, cell(site, across, up)))))

async function build(ctx: Ctx, site: Site) {
  const { bot, memory } = ctx
  const plan = framePlan(site)
  const frame = new Set(plan.map((f) => String(f.pos)))
  for (let depth = 2; depth >= 0; depth--) for (let up = 0; up < 5; up++) for (let across = 0; across < 4; across++) {
    const p = cell(site, across, up, depth)
    const b = at(bot, p)
    if (frame.has(String(p)) && (b?.name === 'obsidian' || (isSolid(b) && !CLICKABLE.test(b!.name) && !plan.find((f) => f.pos.equals(p))!.obsidian))) continue
    if (!isPassable(b)) await dig(ctx, p)
    if (up === 0 && !isSolid(at(bot, p.offset(0, -1, 0)))) await attempt(placeFiller(ctx, p.offset(0, -1, 0)))
  }
  for (const { pos, obsidian } of plan) {
    if (obsidian) await placeAt(ctx, pos, 'obsidian')
    else await placeFiller(ctx, pos)
    memory.obsidianPlaced = plan.filter((f) => f.obsidian && at(bot, f.pos)?.name === 'obsidian').length
    ctx.progress()
  }
}

async function light(ctx: Ctx, site: Site, lit: () => boolean) {
  const { bot } = ctx
  const flint = find(bot, 'flint_and_steel')
  if (!flint) throw new SkillFailed('부싯돌과 부시 없음')
  await equip(ctx, flint)
  const base = at(bot, cell(site, 1, 0))!
  await bot.lookAt(base.position.offset(0.5, 1, 0.5), true)
  await ctx.sleep(150)
  await ctx.guard(bot.activateBlock(base, new Vec3(0, 1, 0)), 3000, '포탈 점화')
  for (let t = 0; t < 20 && !lit(); t++) await ctx.sleep(100)
  if (!lit()) throw new SkillFailed('포탈에 불이 붙지 않음')
  ctx.log.event('portal', { lit: true }, '포탈 점화')
}
