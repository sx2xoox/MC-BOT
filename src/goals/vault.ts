import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { dig, placeFiller, sealSelf } from '../skills/blocks.ts'
import { offend, truced } from '../skills/combat.ts'
import { craft, craftOnce, reclaimStations } from '../skills/craft.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, equip, fillerCount, find } from '../skills/inventory.ts'
import { centerOn } from '../skills/move.ts'
import { classifier, quarry, routeTo } from '../skills/route.ts'
import { at, DIRS, exposed, feet, isEnclosed, touchesLava } from '../skills/world.ts'

const VAULT_RANGE = 110
/** 한자리에서 이만큼(금괴 27개)은 나와야 30초를 기다릴 값을 한다 */
const WORTH = 3
const SEAL_FILLER = 24
/** 떨어진 것은 0.5초 뒤에야 주워진다 */
const CATCH_MS = 1200

/** 몸에서 한 칸 안에 떨어져 벽 너머로도 주워지는 금 블록들 */
export const caught = (cell: Vec3, golds: Vec3[]) =>
  golds.filter((g) => Math.abs(g.x - cell.x) <= 1 && Math.abs(g.z - cell.z) <= 1 && (g.y === cell.y || g.y === cell.y + 1))

/** 금 블록을 가장 많이 거둘 자리. 몸이 들어갈 두 칸은 금 블록이 아니어야 한다 */
export function vaultCell(golds: Vec3[], fits: (cell: Vec3) => boolean, from: Vec3): Vec3 | undefined {
  const cells = new Map<string, Vec3>()
  for (const g of golds) for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) for (const y of [-1, 0]) { const p = g.offset(x, y, z); cells.set(String(p), p) }
  const taken = new Set(golds.map(String))
  return [...cells.values()]
    .filter((p) => !taken.has(String(p)) && !taken.has(String(p.offset(0, 1, 0))))
    .map((p) => ({ p, n: caught(p, golds).length, d: p.distanceTo(from) }))
    .filter(({ n }) => n >= WORTH)
    .sort((a, b) => b.n - a.n || a.d - b.d)
    .find(({ p }) => fits(p))?.p
}

/**
 * 보루에 쌓인 금 블록을 캔다. 하나가 금괴 아홉 개라 금광석을 몇 분 캐는 것보다 훨씬 빠르다.
 * 캐는 순간 둘레의 피글린이 모두 30초쯤 화를 내므로, 먼저 사방을 막고 그 안에서 캔 뒤 풀릴 때까지 기다린다.
 */
export async function raidVault(ctx: Ctx): Promise<boolean> {
  const { bot, memory, log } = ctx
  // 돌 곡괭이로 캐면 금 블록이 그냥 사라진다
  const sharp = () => !!find(bot, (n) => /^(iron|diamond|netherite)_pickaxe$/.test(n))
  if (memory.banned('vault') || (!sharp() && count(bot, 'iron_ingot') < 3)) return false
  const golds = findBlocks(ctx, ['gold_block'], VAULT_RANGE, undefined, 200)
  if (!golds.some((g) => exposed(bot, g))) return false
  const kind = classifier(ctx)
  const cell = vaultCell(golds, (p) => !memory.banned(p) && /soft|hard/.test(kind(p.offset(0, -1, 0))) &&
    [p, p.offset(0, 1, 0)].every((c) => /open|soft/.test(kind(c)) && !touchesLava(bot, c)), bot.entity.position)
  if (!cell) return false
  if (!sharp() && !(await attempt(craft(ctx, 'iron_pickaxe')))) { memory.ban('vault', 120_000); return false }
  await attempt(reclaimStations(ctx))
  const here = () => feet(bot).equals(cell)
  // 이미 화가 나 있으면 보루로 걸어 들어가지 않는다
  if (!here() && !truced()) { ctx.progress(); await ctx.sleep(1000); return true }
  if (!here()) {
    log.event('vault', { pos: cell, blocks: caught(cell, golds).length }, `금 블록 ${caught(cell, golds).length}개가 모인 자리로 감 @ ${cell} (${Math.round(cell.distanceTo(bot.entity.position))}칸)`)
    if (fillerCount(bot) < SEAL_FILLER) await attempt(quarry(ctx, SEAL_FILLER * 2))
    if (!(await attempt(routeTo(ctx, cell))) || !here()) { memory.ban(cell, 300_000); memory.ban('vault', 5_000); return false }
  }
  memory.vault = cell
  const before = count(bot, 'gold_block')
  try {
    if (!(await sealSelf(ctx))) { memory.ban('vault', 60_000); return false }
    await attempt(centerOn(ctx, cell))
    // 모서리 쪽은 캐도 방이 뚫리지 않는다. 벽인 것은 하나씩 캐고 바로 메운다
    const wall = (g: Vec3) => DIRS.some((d) => g.x === cell.x + d.x && g.z === cell.z + d.z)
    for (const g of caught(cell, golds).sort((a, b) => Number(wall(a)) - Number(wall(b)))) {
      if (at(bot, g)?.name !== 'gold_block') continue
      const had = count(bot, 'gold_block')
      offend()
      if (!(await attempt(dig(ctx, g, true)))) continue
      for (const end = Date.now() + CATCH_MS; count(bot, 'gold_block') === had && Date.now() < end;) await ctx.sleep(50)
      if (wall(g)) await attempt(placeFiller(ctx, g))
      ctx.progress()
    }
    await sealSelf(ctx)
  } finally { memory.vault = null }
  log.event('vault', { blocks: count(bot, 'gold_block') - before }, `금 블록 ${count(bot, 'gold_block') - before}개를 캠`)
  await melt(ctx)
  await coolOff(ctx)
  memory.ban('vault', 20_000)
  return true
}

/** 금 블록을 금괴로 푼다 */
export async function melt(ctx: Ctx) {
  while (count(ctx.bot, 'gold_block') && await attempt(craftOnce(ctx, 'gold_ingot')));
}

/** 막힌 방 안에서 피글린의 화가 풀릴 때까지 기다린다 */
export async function coolOff(ctx: Ctx) {
  const { bot } = ctx
  const shield = find(bot, 'shield')
  if (shield) await attempt(equip(ctx, shield))
  while (!truced() && isEnclosed(bot)) { ctx.progress(); await ctx.sleep(500) }
}
