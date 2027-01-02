import type { Recipe } from 'prismarine-recipe'
import type { Block } from 'prismarine-block'
import type { Vec3 } from 'vec3'
import { attempt, bump, SkillFailed, type Ctx, type Station } from '../core/context.ts'
import { isLog, isPlanks, STONE_MATERIALS, STONE_TIER, toolTier } from '../core/items.ts'
import { stoneCount, woodNeeded, woodUnits } from '../core/planner.ts'
import { dig, findStationSpot, inReach, pickup, placeAt, resyncInventory } from './blocks.ts'
import { craftByClicks } from './clicks.ts'
import { count, dropJunk, find, snapshot } from './inventory.ts'
import { distance, goNear } from './move.ts'
import { at } from './world.ts'

/** 서버 레시피는 태그 기반이라 섞어 써도 되지만 데이터에는 단일 재료 레시피만 있다. */
const FAMILIES: ((n: string) => boolean)[] = [isPlanks, (n) => STONE_MATERIALS.includes(n)]

/** 단일 재료 레시피의 각 칸을 실제 보유한 같은 계열 재료로 바꿔 채운다. 재료가 모자라면 null. */
export function fitRecipe(recipe: Recipe, have: Map<number, number>, nameOf: (id: number) => string): Recipe | null {
  const left = new Map(have)
  const take = (id: number): number | null => {
    if (id < 0) return id
    const family = FAMILIES.find((f) => f(nameOf(id)))
    const pick = (left.get(id) ?? 0) > 0 ? id
      : family && [...left].filter(([i, n]) => n > 0 && family(nameOf(i))).sort((a, b) => b[1] - a[1])[0]?.[0]
    if (pick === undefined) return null
    left.set(pick, left.get(pick)! - 1)
    return pick
  }
  const fit = (cell: { id: number }) => { const id = take(cell.id); return id === null ? null : { ...cell, id } }
  const shape = recipe.inShape?.map((row) => row.map(fit))
  const ingredients = recipe.ingredients?.map(fit)
  if (shape?.flat().includes(null) || ingredients?.includes(null)) return null
  return Object.assign(Object.create(Object.getPrototypeOf(recipe)), recipe, { inShape: shape ?? recipe.inShape, ingredients: ingredients ?? recipe.ingredients })
}

/**
 * 제작이 어긋나면 재료가 2x2 제작 칸에 남아 인벤토리에서 사라진 것처럼 보인다.
 * 인벤토리 창을 닫으면 서버가 남은 재료를 돌려준다.
 */
async function recoverGrid(ctx: Ctx) {
  ctx.bot._client.write('close_window', { windowId: 0 })
  await ctx.sleep(600)
}

async function findRecipe(ctx: Ctx, name: string): Promise<Recipe> {
  const { bot } = ctx
  const item = bot.registry.itemsByName[name]
  if (!item) throw new SkillFailed(`${name}: 이 버전에 없는 아이템`)
  for (let tries = 0; tries < 2; tries++) {
    const have = new Map<number, number>()
    for (const i of bot.inventory.items()) have.set(i.type, (have.get(i.type) ?? 0) + i.count)
    for (const r of bot.recipesAll(item.id, null, true)) {
      const fitted = fitRecipe(r, have, (id) => bot.registry.items[id]?.name ?? '')
      if (fitted) return fitted
    }
    await recoverGrid(ctx)
  }
  throw new SkillFailed(`${name}: 재료 부족`)
}

/** 원목을 판자로 바꿔 판자 n개 이상을 확보한다. */
export async function ensurePlanks(ctx: Ctx, n: number) {
  while (count(ctx.bot, isPlanks) < n) {
    if (!find(ctx.bot, isLog)) await recoverGrid(ctx)
    const log = find(ctx.bot, isLog)
    if (!log) throw new SkillFailed('나무 부족')
    await craftOnce(ctx, log.name.replace(/_(log|stem)$/, '_planks'))
  }
}
export async function ensureSticks(ctx: Ctx, n: number) {
  while (count(ctx.bot, 'stick') < n) {
    await ensurePlanks(ctx, 2)
    await craftOnce(ctx, 'stick')
  }
}

const SYNC_MS = 250

export async function craftOnce(ctx: Ctx, name: string, table?: Block) {
  for (let tries = 0; ; tries++) {
    await dropJunk(ctx, 2) // 빈칸이 없으면 만든 것을 꺼내지 못한다
    const recipe = await findRecipe(ctx, name)
    if (recipe.requiresTable && !table) throw new SkillFailed(`${name}: 작업대 필요`)
    const before = count(ctx.bot, name)
    ctx.check()
    // 제작은 짧고 중간에 끊으면 재료가 격자에 남으므로 중단 신호와 무관하게 끝까지 기다린다
    const crafted = await attempt(uninterrupted(craftByClicks(ctx.bot, recipe, table), 12_000, `${name} 제작`))
    // 서버의 인벤토리 재동기화 패킷이 다음 제작 도중에 도착하면 클릭이 어긋나므로 먼저 받아 둔다
    await new Promise((r) => setTimeout(r, crafted ? SYNC_MS : SYNC_MS * 3))
    ctx.check()
    if (count(ctx.bot, name) > before) break
    await recoverGrid(ctx)
    await resyncInventory(ctx.bot) // 가방이 어긋난 채로는 몇 번을 눌러도 거부된다
    if (tries >= 2) throw new SkillFailed(`${name} 제작 실패(서버 거부)`)
  }
  bump(ctx.stats.crafted, name)
  ctx.progress()
}

export async function uninterrupted<T>(op: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([op, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('시간 초과')), ms) })])
  } catch (err) {
    op.catch(() => {})
    throw new SkillFailed(`${label}: ${err instanceof Error ? err.message : err}`)
  } finally { clearTimeout(timer) }
}

/** 손 닿는 곳에 작업대/화로를 준비한다. 새로 놓은 것은 memory에 남겨 중단돼도 회수한다. */
export async function openStation(ctx: Ctx, kind: 'crafting_table' | 'furnace', exclude: Vec3[] = []): Promise<Block> {
  const { bot, memory } = ctx
  const near = memory.stations.find((s) => s.kind === kind && at(bot, s.pos)?.name === kind && inReach(ctx, s.pos) &&
    !exclude.some((e) => e.equals(s.pos)))
  if (near) return at(bot, near.pos)!
  if (!count(bot, kind)) {
    if (kind === 'crafting_table') { await ensurePlanks(ctx, 4); await craftOnce(ctx, kind) }
    else await craft(ctx, 'furnace')
  }
  const spot = await findStationSpot(ctx)
  // 응답이 늦어 실패로 보여도 실제로는 놓였을 수 있으니 먼저 기억해 둔다
  const station: Station = { pos: spot, kind, tries: 0 }
  memory.stations.push(station)
  try { await placeAt(ctx, spot, kind) } catch (err) {
    if (at(bot, spot)?.name !== kind) memory.stations = memory.stations.filter((s) => s !== station)
    memory.ban(spot, 60_000)
    throw err
  }
  return at(bot, spot)!
}

/** 설치했던 작업대·화로를 캐서 챙긴다. 화로 안의 아이템도 함께 떨어져 회수된다. */
export async function reclaimStations(ctx: Ctx) {
  const { bot, memory } = ctx
  for (const s of [...memory.stations].sort((a, b) => distance(bot, a.pos) - distance(bot, b.pos))) {
    const forget = () => { memory.stations = memory.stations.filter((x) => x !== s) }
    if (s.tries++ >= 3 || distance(bot, s.pos) > 80) { forget(); continue }
    if (!inReach(ctx, s.pos) && !(await attempt(goNear(ctx, s.pos, 2, 30_000)))) continue
    if (at(bot, s.pos)?.name !== s.kind) { forget(); continue }
    if (await attempt(dig(ctx, s.pos))) {
      await ctx.sleep(250)
      await pickup(ctx, 5, undefined, 8000)
      forget()
    }
  }
}

/** 이름으로 아이템 하나를 만든다. 판자·막대기·작업대는 알아서 준비한다. */
export async function craft(ctx: Ctx, name: string) {
  // 작업대부터: 새로 만들면 판자를 쓰므로 재료 준비보다 먼저 해야 한다
  const table = await openStation(ctx, 'crafting_table')
  const sticks = /_(pickaxe|axe)$/.test(name) ? 2 : name.endsWith('_sword') ? 1 : 0
  const planks = name === 'shield' ? 6 : name === 'wooden_pickaxe' || name.endsWith('_bed') ? 3 : 0
  const make = async () => {
    if (sticks) await ensureSticks(ctx, sticks)
    if (planks) await ensurePlanks(ctx, planks)
    await craftOnce(ctx, name, table)
  }
  // 서버가 중간 재료 제작을 되돌린 경우가 있어 한 번 더 해 본다
  if (!(await attempt(make()))) { await recoverGrid(ctx); await make() }
  ctx.log.event('craft', { item: name }, `${name} 제작`)
}

/** 땅속에서 곡괭이가 깨지기 전에 돌 곡괭이를 만들어 이름이 kind로 끝나는 것을 want개로 유지한다. */
export async function keepSparePickaxe(ctx: Ctx, kind: 'pickaxe' | 'stone_pickaxe', want: number) {
  const s = snapshot(ctx.bot)
  const usable = s.tools.filter((n) => n.endsWith(kind) && toolTier(n, 'pickaxe') >= STONE_TIER).length
  if (usable >= want || stoneCount(s) < 3 || woodUnits(s) < woodNeeded(s) + 1) return
  await attempt(craft(ctx, 'stone_pickaxe'))
  await reclaimStations(ctx)
}
