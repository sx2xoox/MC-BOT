import { dropName } from '../core/compat.ts'
import type { Block } from 'prismarine-block'
import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { requestInventory } from './clicks.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { FILLER_BLOCKS } from '../core/items.ts'
import { equip, equipToolFor, fillerCount, find } from './inventory.ts'
import { cliffAhead, lavaAhead, goals, goTo, centerOn } from './move.ts'
import { badDrop, FACES, at, center, feet, isAir, isLava, isLiquid, isSolid, openings, provokes, spillsLava, touchesLava, touchesLiquid } from './world.ts'

const REACH = 4.4
export const inReach = (ctx: Ctx, p: Vec3) =>
  ctx.bot.entity.position.offset(0, 1.62, 0).distanceTo(center(p)) <= REACH

/** 손 닿는 블록 하나를 캔다. 위에서 모래·자갈이 떨어지면 빌 때까지 반복한다. */
/**
 * minecraft-data 1.21+는 광석·흑요석의 재질이 'incorrect_for_wooden_tool'로 잘못 들어 있어
 * 곡괭이 속도가 빠진 채 계산된다(흑요석 9.4초 → 75초). 실제로는 모두 곡괭이 블록이다.
 */
export function fixPickaxeBlocks(registry: { blocksArray: { material?: string }[] }) {
  for (const b of registry.blocksArray) if (b.material?.startsWith('incorrect_for_')) b.material = 'mineable/pickaxe'
}

/** bold면 피글린이 화내는 것을 무릅쓴다. 사방을 막고서만 쓴다 */
export async function dig(ctx: Ctx, pos: Vec3, bold = false) {
  const { bot } = ctx
  const open = (b: ReturnType<typeof at>) => !b || isAir(b) || isLiquid(b) || b.boundingBox === 'empty'
  for (let i = 0, poured = false; i < 24; i++) {
    // 쏟아지던 자갈은 떨어지는 동안 눈에 안 보인다. 비었다고 바로 들어서면 머리 위로 떨어져 묻힌다
    if (poured && open(at(bot, pos))) await ctx.sleep(450)
    const block = at(bot, pos)
    if (!block || open(block)) return
    // 서버는 이보다 먼 채굴을 말없이 되돌리므로, 캤다고 착각하지 않게 미리 막는다
    if (bot.entity.position.offset(0, 1.62, 0).distanceTo(center(pos)) > 6) throw new SkillFailed('손이 닿지 않음')
    if (!block.diggable || block.name === 'spawner') throw new SkillFailed(`${block.name}은 캘 수 없음`)
    if (!bold && provokes(bot, pos)) throw new SkillFailed('피글린 곁에서 금광석을 캐지 않음')
    if (pos.equals(feet(bot).offset(0, -1, 0)) && badDrop(bot, pos.offset(0, -1, 0))) throw new SkillFailed('발밑을 캐면 떨어짐')
    await equipToolFor(ctx, block)
    await ctx.guard(bot.dig(block, true), bot.digTime(block) + 4000, `${block.name} 캐기`)
    const above = at(bot, pos.offset(0, 1, 0))
    if (!poured && (!above || !/sand$|gravel|concrete_powder/.test(above.name))) return
    if (!poured) await ctx.sleep(400)
    poured = true
  }
}

/** 캐도 용암·물이 쏟아지지 않는가 */
export const safeToOpen = (ctx: Ctx, p: Vec3) => {
  const b = at(ctx.bot, p)
  return !!b && !isLiquid(b) && !touchesLava(ctx.bot, p) && !spillsLava(ctx.bot, p) && (isAir(b) || !touchesLiquid(ctx.bot, p))
}

/** 누르면 열리는 블록. 여기에 대고는 다른 블록을 놓지 못한다 */
export const CLICKABLE = /crafting_table|furnace|smoker|chest|barrel|door|_bed$|anvil|table|button|lever|gate/

const supportFace = (ctx: Ctx, pos: Vec3) =>
  FACES.find((f) => { const b = at(ctx.bot, pos.plus(f)); return isSolid(b) && !CLICKABLE.test(b!.name) })

const REFUSALS = 3
let refused = 0

/** 가방이 서버와 어긋나 없는 블록을 놓으려 들 때, 틀린 상태 번호로 빈 곳을 눌러 전체를 다시 받는다 */
export async function resyncInventory(bot: Bot) {
  if (bot.currentWindow) return
  const fresh = new Promise<void>((done) => { bot._client.once('window_items', () => done()); setTimeout(done, 500) })
  const list = () => bot.inventory.slots.map((i) => (i ? `${i.name}x${i.count}` : '-'))
  const before = list()
  requestInventory(bot)
  await fresh
  if (process.env.DEBUG_BOT) console.debug(`  · 가방을 다시 맞춤, 손 ${bot.quickBarSlot} ${bot.heldItem?.name}x${bot.heldItem?.count}, 달랐던 칸 ${list().flatMap((v, n) => (v === before[n] ? [] : [`${n}: ${before[n]}→${v}`])).join(' ')}`)
}

/** 이웃한 단단한 블록을 짚고 pos 칸에 블록을 놓는다. 물·용암 칸도 덮어쓴다. */
export async function placeAt(ctx: Ctx, pos: Vec3, match: string | ((n: string) => boolean)) {
  const { bot } = ctx
  const current = at(bot, pos)
  if (isSolid(current)) return
  // 풀·꽃·버섯·덩굴 제거. dig은 통과할 수 있는 칸을 이미 뚫린 것으로 보고 넘어가므로 직접 캔다
  if (current && !isAir(current) && !isLiquid(current) && current.diggable) await ctx.guard(bot.dig(current, true), 3000, `${current.name} 제거`)
  const item = find(bot, match)
  if (!item) throw new SkillFailed('놓을 블록이 없음')
  const face = supportFace(ctx, pos)
  if (!face) throw new SkillFailed('짚을 블록이 없음')
  await equip(ctx, item)
  const ref = at(bot, pos.plus(face))!
  await bot.lookAt(center(ref.position).minus(face.scaled(0.5)), true) // placeBlock의 느린 시선 회전을 건너뛴다
  const slot = item.slot, before = bot.inventory.slots[slot]?.count ?? 0
  try {
    await ctx.guard(bot.placeBlock(ref, face.scaled(-1)), 6000, `${item.name} 설치`)
    refused = 0
  } catch (e) {
    if (++refused >= REFUSALS) { refused = 0; await resyncInventory(bot) }
    throw e
  }
  // 서버는 남은 개수를 틱이 끝나야 알려 준다. 한 틱에 여러 개를 놓으면 다 쓴 블록을 계속 쥐고 있게 되므로 바로 줄여 둔다
  const left = bot.inventory.slots[slot]
  if (left?.type === item.type && left.count === before) {
    if (before > 1) left.count--
    else bot.inventory.updateSlot(slot, null as never)
  }
}

/** 짚을 곳이 없는 칸을 메우기 전에 받침을 놓을 이웃 칸. 자기 몸이 있는 칸에는 놓을 수 없다. */
export function scaffoldCell(ctx: Ctx, pos: Vec3): Vec3 | undefined {
  if (supportFace(ctx, pos)) return undefined
  const f = feet(ctx.bot)
  const body = [f, f.offset(0, 1, 0)]
  return FACES.map((d) => pos.plus(d)).find((q) =>
    !body.some((b) => b.equals(q)) && !isSolid(at(ctx.bot, q)) && inReach(ctx, q) && !!supportFace(ctx, q))
}

/** 아무 잡석으로 칸을 메운다. 허공이라 짚을 곳이 없으면 옆 칸에 받침부터 놓는다. */
export async function placeFiller(ctx: Ctx, pos: Vec3) {
  const base = scaffoldCell(ctx, pos)
  if (base) await placeFiller(ctx, base)
  const name = FILLER_BLOCKS.find((n) => find(ctx.bot, n))
  if (!name) throw new SkillFailed('막을 블록이 없음')
  await placeAt(ctx, pos, name)
}

/** 몸을 둘러싼 뚫린 칸을 전부 막는다. 짚을 곳이 생길 수 있어 여러 번 훑는다. */
export async function sealSelf(ctx: Ctx): Promise<boolean> {
  if (isLiquid(at(ctx.bot, feet(ctx.bot).offset(0, 1, 0)))) return false // 물속에서 막으면 숨이 막혀 죽는다
  await attempt(centerOn(ctx, feet(ctx.bot)))
  for (let pass = 0; pass < 3; pass++) {
    const open = openings(ctx.bot)
    if (!open.length) return true
    for (const p of open) await attempt(placeFiller(ctx, p))
  }
  return openings(ctx.bot).length === 0
}

/** 근처에 떨어진 아이템을 줍는다. */
export async function pickup(ctx: Ctx, radius = 6, match: (name: string) => boolean = () => true, maxMs = 12_000, mode: 'travel' | 'combat' = 'travel') {
  const { bot, memory } = ctx
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    ctx.check()
    const drop = Object.values(bot.entities)
      .filter((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) <= radius && !memory.banned(`drop${e.id}`))
      .filter((e) => { const name = dropName(e); return !!name && match(name) && !isLava(at(bot, e.position.floored())) })
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
    if (!drop) return
    const p = drop.position.floored()
    const reached = await attempt(goTo(ctx, new goals.GoalNear(p.x, p.y, p.z, 1), 6000, mode))
    if (reached) {
      // 마지막 한 칸은 직접 다가가서 습득 판정에 들어간다
      const end = Date.now() + 1200
      while (bot.entities[drop.id] && Date.now() < end) {
        const away = bot.entity.position.distanceTo(drop.position)
        if (lavaAhead(bot, drop.position) || cliffAhead((c) => at(bot, c), bot.entity.position, drop.position)) break
        if (away > 0.8 && Math.abs(drop.position.y - bot.entity.position.y) < 1.2) {
          await bot.lookAt(drop.position.offset(0, bot.entity.height, 0), true)
          bot.setControlState('forward', true)
        } else bot.setControlState('forward', false)
        await ctx.sleep(50)
      }
      bot.setControlState('forward', false)
    }
    if (bot.entities[drop.id]) memory.ban(`drop${drop.id}`, 30_000)
  }
}

/** 캐면 막을 블록(FILLER_BLOCKS)이 나오는 블록 */
const GIVES_FILLER = /^(stone|cobblestone|deepslate|cobbled_deepslate|dirt|grass_block|andesite|diorite|granite|tuff|netherrack|nether_bricks|soul_sand|soul_soil|basalt|blackstone)$/

/** 막을 블록이 없으면 곁의 벽을 파서 얻는다. 가까운 벽부터, want개가 모일 때까지. */
export async function gatherFiller(ctx: Ctx, want = 2) {
  const { bot } = ctx
  const from = feet(bot)
  const cells: Vec3[] = []
  // 발밑과 디디고 선 층은 건드리지 않는다
  for (let x = -2; x <= 2; x++) for (let y = 0; y <= 2; y++) for (let z = -2; z <= 2; z++) if (x || z) cells.push(from.offset(x, y, z))
  cells.sort((a, b) => a.distanceTo(from) - b.distanceTo(from))
  // 맨손으로 돌을 캐면 7초가 걸리고 나오는 것도 없다
  const bare = !bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))
  let tries = 0
  for (const p of cells) {
    if (fillerCount(bot) >= want || tries >= 8) return
    if (bare && !/^(dirt|grass_block|soul_sand|soul_soil)$/.test(at(bot, p)?.name ?? '')) continue
    if (!GIVES_FILLER.test(at(bot, p)?.name ?? '') || !FACES.some((f) => !isSolid(at(bot, p.plus(f)))) || !safeToOpen(ctx, p)) continue
    tries++
    if (await attempt(dig(ctx, p))) await pickup(ctx, 3, undefined, 2000)
  }
}

/** 화로·작업대를 놓을 칸을 고른다. 굴 안이라 자리가 없으면 벽을 한 칸 판다. */
export async function findStationSpot(ctx: Ctx): Promise<Vec3> {
  const { bot, memory } = ctx
  const origin = feet(bot)
  // 엔티티와 겹치는 칸은 서버가 설치를 거부한다 (봇이 칸 경계에 걸쳐 있는 경우 포함)
  const blocked = (p: Vec3) => memory.banned(p) || Object.values(bot.entities).some((e) => e.name !== 'item' &&
    Math.abs(e.position.x - p.x - 0.5) < 0.5 + (e.width || 0.6) / 2 && Math.abs(e.position.z - p.z - 0.5) < 0.5 + (e.width || 0.6) / 2 &&
    e.position.y < p.y + 1 && e.position.y + (e.height || 1.8) > p.y)
  const supported = (p: Vec3) => FACES.some((f) => { const b = at(bot, p.plus(f)); return isSolid(b) && !CLICKABLE.test(b!.name) })
  const cells: Vec3[] = []
  for (let y = 0; y <= 1; y++) for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
    if (x || z) cells.push(origin.offset(x, y, z))
  }
  cells.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
  const free = (b: Block | null) => isAir(b) || /^(short_grass|grass|fern|snow|dead_bush)$/.test(b?.name ?? '')
  const open = cells.find((p) => !blocked(p) && free(at(bot, p)) && supported(p) && isSolid(at(bot, p.offset(0, -1, 0))) && at(bot, p.offset(0, -1, 0))!.name !== 'pointed_dripstone')
  if (open) return open
  const wall = cells.find((p) => !blocked(p) && p.distanceTo(origin) <= 1.5 && isSolid(at(bot, p)) && at(bot, p)!.diggable &&
    !CLICKABLE.test(at(bot, p)!.name) && safeToOpen(ctx, p))
  if (!wall) throw new SkillFailed('설치할 자리가 없음')
  await dig(ctx, wall)
  return wall
}
