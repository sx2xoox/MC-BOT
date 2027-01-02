import type { Window } from 'prismarine-windows'
import { Vec3 } from 'vec3'
import { far, GRIDS, spots } from '../core/seedmap.ts'
import { runStraight } from '../skills/run.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { BEDS, bedCount } from '../core/planner.ts'
import { isBed } from '../core/items.ts'
import { dig, pickup } from '../skills/blocks.ts'
import { standUp, takeAll } from '../skills/clicks.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, equipBestGear, snapshot } from '../skills/inventory.ts'
import { goInTown, goals, goTo } from '../skills/move.ts'
import { at } from '../skills/world.ts'

const SIGHT = 128, FAR = 320, NEAR = 48, MAX_MS = 110_000, HAY = 4, MAX_CHESTS = 5
const GOODS = /^(iron|gold)_ingot$|^(diamond|obsidian|bread|coal|flint_and_steel|flint|bucket|iron_ore|arrow|bow|string|hay_block|wheat|stick)$|^(iron|diamond)_(pickaxe|sword|axe|chestplate|leggings|helmet|boots)$|^golden_boots$|_log$/
/** 마을임을 알리는 블록. 들판에는 없다 */
const SIGNS = ['bell', 'hay_block', 'composter', 'lectern', 'smithing_table', 'blast_furnace', 'cartography_table', 'fletching_table']

/** 시작점 곁의 마을에서 침대와 건초와 상자 속 철을 챙긴다. 양과 돼지를 쫓고 굴을 파는 시간을 아낀다. 마을이 안 보이면 바로 넘어간다 */
export async function village(ctx: Ctx) {
  const { bot, memory, log } = ctx
  for (let t = 0; t < 30 && !findBlocks(ctx, SIGNS, SIGHT, undefined, 1).length; t++) { ctx.progress(); await ctx.sleep(100) } // 막 접속해 아직 지형이 덜 왔다
  const sighted = () => findBlocks(ctx, SIGNS, SIGHT, undefined, 1).length > 0
  // 시드를 알면 마을이 아직 안 보여도 그쪽으로 가 본다
  const spot = ctx.config.seed === null || sighted() ? undefined : spots(ctx.config.seed, GRIDS.village, bot.entity.position).find((s) => far(s, bot.entity.position) < FAR)
  if (spot) {
    log.event('village', { spot }, `마을이 있을 자리로 감 @ (${spot.x}, ${spot.z}), ${Math.round(far(spot, bot.entity.position))}칸`)
    const to = new Vec3(spot.x + 8, bot.entity.position.y, spot.z + 8)
    for (let leg = 0; leg < 12 && !sighted() && far(to, bot.entity.position) > 16; leg++) await head(ctx, to, 8, sighted)
  }
  const beds = Object.keys(bot.registry.blocksByName).filter(isBed)
  const since = memory.villageSince ??= Date.now()
  if (findBlocks(ctx, SIGNS, SIGHT, undefined, 1).length) {
    log.event('village', { pos: bot.entity.position.floored() }, '마을이 보여 털러 감')
    const start = snapshot(bot)
    const next = () => {
      const chest = memory.chests < MAX_CHESTS ? findBlocks(ctx, ['chest'], SIGHT, (p) => p.y > 50, 16) : []
      const bed = bedCount(snapshot(bot)) < BEDS ? findBlocks(ctx, beds, SIGHT, undefined, 32) : []
      const hay = count(bot, 'hay_block') < HAY ? findBlocks(ctx, ['hay_block'], SIGHT, undefined, 32) : []
      return [...chest, ...bed, ...hay].sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]
    }
    const missed = new Set<string>()
    while (Date.now() - since < MAX_MS) {
      ctx.check(); ctx.progress()
      const p = next()
      // 마을 끄트머리만 보이는 동안은 침대도 상자도 아직 안 보인다. 더 다가가 본다
      const sign = p ? undefined : findBlocks(ctx, SIGNS, SIGHT, undefined, 1)[0]
      if (sign && far(sign, bot.entity.position) > NEAR && !missed.has(String(sign))) { missed.add(String(sign)); await head(ctx, sign, 16); continue }
      if (!p) break
      // 멀리서는 청크가 덜 와서 길을 셈해 봐야 도중에 끊긴다. 곧장 달려 다가간다
      if (far(p, bot.entity.position) > NEAR && !missed.has(String(p))) { for (let leg = 0; leg < 6 && far(p, bot.entity.position) > NEAR; leg++) await head(ctx, p, NEAR - 8) }
      // 두 칸 거리면 담 너머에서 캐고는 침대를 방 안에 두고 온다. 바로 옆 칸은 언제나 같은 방이다
      const t0 = Date.now()
      const went = await attempt(goInTown(ctx, p, isBed(at(bot, p)?.name ?? '') ? 1 : 2, 8_000 + bot.entity.position.distanceTo(p) * 300))
      if (process.env.DEBUG_BOT) console.debug(`  · 마을 ${at(bot, p)?.name} ${p} ${went ? '닿음' : '못 감'} ${Date.now() - t0}ms 지금 ${bot.entity.position.floored()}`)
      if (!went) { memory.ban(p, missed.has(String(p)) ? 600_000 : 15_000); missed.add(String(p)); continue } // 집을 돌아 들어가야 하는 것은 다른 쪽에서 한 번 더 가 본다
      if (at(bot, p)?.name === 'chest') { memory.ban(p, 600_000); memory.chests++; await attempt(loot(ctx, p)); continue }
      if (!(await attempt(dig(ctx, p)))) { memory.ban(p, 600_000); continue }
      await ctx.sleep(300) // 떨어진 것이 보이기까지
      await pickup(ctx, 5, (n) => isBed(n) || n === 'hay_block', 2500)
    }
    log.event('village', { beds: bedCount(snapshot(bot)), hay: count(bot, 'hay_block'), before: start.items }, `마을에서 침대 ${bedCount(snapshot(bot))}개, 건초 ${count(bot, 'hay_block')}개, 철 ${count(bot, 'iron_ingot')}개 (${Math.round((Date.now() - since) / 1000)}초)`)
  }
  memory.looted = true
}

/** to 쪽으로 곧장 달리고, 막히면 조금만 길을 셈해 넘어간다 */
async function head(ctx: Ctx, to: Vec3, within: number, stop?: () => boolean) {
  const { bot } = ctx
  if (await runStraight(ctx, to, 15_000, within, stop) >= 6 || stop?.()) return
  const p = bot.entity.position, d = Math.min(20, far(to, p)), a = Math.atan2(to.z - p.z, to.x - p.x)
  await attempt(goTo(ctx, new goals.GoalNearXZ(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d, 4), 10_000))
}

async function loot(ctx: Ctx, pos: ReturnType<typeof findBlocks>[number]) {
  const { bot } = ctx
  standUp(bot)
  const window = (await ctx.guard(bot.openBlock(at(bot, pos)!), 4000, '상자 열기')) as unknown as Window
  const got: string[] = []
  try {
    for (let slot = 0; slot < window.inventoryStart; slot++) {
      const item = window.slots[slot]
      if (!item || !GOODS.test(item.name)) continue
      got.push(`${item.name}×${item.count}`)
      await takeAll(bot, window, slot)
    }
  } finally { bot.closeWindow(window) }
  if (got.length) await equipBestGear(ctx)
  ctx.log.event('chest', { pos, got }, `상자에서 ${got.join(', ') || '쓸 것 없음'}`)
}
