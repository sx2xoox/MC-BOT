import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { exitPoint } from '../core/stronghold.ts'
import { far, strongholds } from '../core/seedmap.ts'
import { PORTAL_OBSIDIAN } from '../core/planner.ts'
import { travel } from './blazeRods.ts'
import { usePortal } from './enterNether.ts'
import { salvage } from './salvage.ts'
import { findDen, inDen, slipAway } from '../skills/den.ts'
import { inReach, resyncInventory } from '../skills/blocks.ts'
import { count, equip, fillerCount, find } from '../skills/inventory.ts'
import { findBlocks } from '../skills/gather.ts'
import { restock, routeTo } from '../skills/route.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { at, DIRS, dimensionOf, feet, isAir, isSolid } from '../skills/world.ts'
import { offPerch } from '../skills/leap.ts'
import { leavePortal, stepTo } from '../skills/move.ts'

/** 이보다 멀면 네더를 가로지르느니 가까운 고리 밑에서 나간다 */
const SHORTCUT = 400
const WALL_OBSIDIAN = 4, TRIP_BLOCKS = 32

/** 요새가 놓이는 고리 밑까지 네더로 질러간 뒤(한 칸이 지상의 여덟 칸) 가져온 흑요석으로 포탈을 지어 나간다. */
export async function leaveNether(ctx: Ctx) {
  const { bot, memory } = ctx
  // 다시 접속해 방을 잊었어도 스포너 곁이면 같은 자리를 다시 찾는다
  const spawner = memory.den ? undefined : findBlocks(ctx, ['spawner'], 6, undefined, 1)[0]
  const den = memory.den ?? (spawner ? findDen(ctx, spawner) : null)
  memory.den = null
  if (den && (inDen(bot, den) || spawner)) await slipAway(ctx, den)
  const p = bot.entity.position
  // 흑요석이 빠듯한데 가방이 서버와 어긋나 하나 모자라면, 틀을 아홉 칸까지 짓고 나가지도 돌아가지도 못한다
  const have = () => count(bot, 'obsidian') + memory.obsidianPlaced
  if (have() >= PORTAL_OBSIDIAN && have() < PORTAL_OBSIDIAN + 2 && !memory.banned('resync')) { memory.ban('resync', 30_000); await resyncInventory(bot) }
  if (memory.portal && have() < PORTAL_OBSIDIAN && !findBlocks(ctx, ['nether_portal'], 8, undefined, 1).length) {
    ctx.log.event('portal', { have: have() }, `흑요석이 ${PORTAL_OBSIDIAN - have()}개 모자라 짓던 포탈을 두고 감`)
    memory.portal = null; memory.obsidianPlaced = 0
  }
  if (count(bot, 'obsidian') < PORTAL_OBSIDIAN) memory.entry ??= findBlocks(ctx, ['nether_portal'], 64, undefined, 1)[0] ?? null // 다시 접속해 잊었어도 보이면 그리로 간다
  if (!memory.portal && count(bot, 'obsidian') < PORTAL_OBSIDIAN && memory.entry) return goBack(ctx, memory.entry)
  // 시드를 알면 요새 바로 밑까지 네더로 질러간다. 지상에서 천 칸 넘게 걷는 몇 분이 통째로 없어진다
  const under = ctx.config.seed === null ? undefined : strongholds(ctx.config.seed).map((s) => ({ x: s.x / 8, z: s.z / 8 })).sort((a, b) => far(a, p) - far(b, p))[0]
  const to = under && far(under, p) < SHORTCUT ? under : exitPoint(p.x, p.z)
  // 엔더맨 사냥에 블록을 다 쓰고 길을 나서면 낭떠러지도 못 건너고, 적이 몰려도 숨지 못한다
  if (!memory.portal && fillerCount(bot) < TRIP_BLOCKS && !memory.banned('restock')) {
    memory.ban('restock', 60_000)
    await attempt(restock(ctx, TRIP_BLOCKS * 2))
  }
  if (!memory.portal && Math.hypot(to.x - p.x, to.z - p.z) > 40) return travel(ctx, new Vec3(Math.round(to.x), 117, Math.round(to.z)))
  await usePortal(ctx, 'overworld')
  await leavePortal(ctx)
  // 드래곤 앞의 벽은 침대 폭발을 견뎌야 한다. 나온 포탈의 틀에서 모자란 만큼만 캔다
  if (count(bot, 'obsidian') < WALL_OBSIDIAN) await attempt(salvage(ctx, WALL_OBSIDIAN))
  await offPerch(ctx)
}

async function relight(ctx: Ctx, lit: () => boolean) {
  const { bot } = ctx
  const sill = findBlocks(ctx, ['obsidian'], 24, (p) => [1, 2, 3].every((k) => isAir(at(bot, p.offset(0, k, 0)))) && at(bot, p.offset(0, 4, 0))?.name === 'obsidian', 40)[0]
  const flint = find(bot, 'flint_and_steel')
  if (!sill || !flint) return
  if (!inReach(ctx, sill)) await attempt(routeTo(ctx, sill.offset(0, 1, 0), undefined, 2))
  await equip(ctx, flint)
  await bot.lookAt(sill.offset(0.5, 1, 0.5), true)
  await ctx.sleep(150)
  await ctx.guard(bot.activateBlock(at(bot, sill)!, new Vec3(0, 1, 0)), 3000, '포탈 점화')
  for (let t = 0; t < 20 && !lit(); t++) await ctx.sleep(100)
  ctx.log.event('portal', { pos: sill, lit: lit() }, lit() ? '꺼진 포탈에 다시 불을 붙임' : '꺼진 포탈에 불이 붙지 않음')
}

/** 흑요석이 없으면 들어온 포탈로 돌아가 나간다 */
async function goBack(ctx: Ctx, entry: Vec3) {
  const { bot, memory, log } = ctx
  const flat = () => Math.hypot(entry.x - bot.entity.position.x, entry.z - bot.entity.position.z)
  // 백 칸 안쪽이면 높은 데로 올라갔다 내려오지 않고 곧장 간다
  if (flat() > 24 && flat() <= 100 && !memory.banned('goBack')) { memory.ban('goBack', 120_000); await attempt(routeTo(ctx, entry, undefined, 3)) }
  if (flat() > 40) { log.event('portal', { pos: entry }, `들어온 포탈로 돌아감 @ ${entry} (${Math.round(flat())}칸)`); return travel(ctx, new Vec3(entry.x, 117, entry.z)) }
  const portal = () => findBlocks(ctx, ['nether_portal'], 48, (p) => isSolid(at(bot, p.offset(0, -1, 0))), 32)[0]
  // 포탈 옆 칸까지만 길을 내고, 마지막 한 칸은 걸어 들어간다
  // 가스트의 불덩이에 꺼졌으면 틀 안쪽 바닥에 다시 불을 붙인다
  if (!portal() && flat() < 16) await attempt(relight(ctx, () => !!portal()))
  const door = portal()
  if (!door) { await tunnelTo(ctx, entry, 3, { maxSteps: 120 }); if (!portal()) { memory.entry = null; throw new SkillFailed('들어온 포탈이 보이지 않음') } return }
  const side = DIRS.map((d) => door.plus(d)).filter((p) => at(bot, p)?.name !== 'nether_portal' && at(bot, p)?.name !== 'obsidian')
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  for (const p of side) if (feet(bot).equals(p) || await attempt(routeTo(ctx, p))) { await attempt(stepTo(ctx, door)); break }
  for (let t = 0; t < 40 && dimensionOf(bot) === 'the_nether'; t++) { ctx.progress(); await ctx.sleep(250) }
  if (dimensionOf(bot) === 'the_nether') throw new SkillFailed('포탈에 들어가지 못함')
  await ctx.sleep(1000)
  await leavePortal(ctx)
}
