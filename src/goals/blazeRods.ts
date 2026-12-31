import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { BLAZE_RODS } from '../core/planner.ts'
import { gatherFiller, placeFiller } from '../skills/blocks.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, fillerCount } from '../skills/inventory.ts'
import { goals, goTo } from '../skills/move.ts'
import { atPost, findPost, holdPost, takePost } from '../skills/post.ts'
import { dash, inRock, tunnelStep, tunnelTo } from '../skills/tunnel.ts'
import { DIRS, feet, openings } from '../skills/world.ts'

/** 이 높이는 대부분 단단한 네더랙이라 가스트와 용암 바다를 피해 곧게 갈 수 있다. 천장 기반암은 122 위부터 */
const TRAVEL_Y = 100
const SIGHT = 120
const rods = (ctx: Ctx) => count(ctx.bot, 'blaze_rod')

/** 네더 요새를 찾아 스포너 곁에서 블레이즈를 잡아 막대를 모은다. 싸움 자체는 적 대응 인터럽트가 맡는다. */
export async function blazeRods(ctx: Ctx) {
  const spawner = findBlocks(ctx, ['spawner'], SIGHT)[0]
  if (spawner) return farm(ctx, spawner)
  const bricks = findBlocks(ctx, ['nether_bricks'], SIGHT, undefined, 2000)
  if (bricks.length) return searchFortress(ctx, bricks)
  await travel(ctx)
}

/**
 * 요새는 432칸 격자마다 하나씩, 칸 안의 0~368 자리에 놓인다(요새 아니면 보루).
 * 그 가운데를 지나는 줄을 따라가면 좌우 시야에 대부분 걸린다.
 */
const GRID = 432
const LANE = 184
const LANE_SLACK = 24
/** 지금 자리에서 가장 가까운 줄까지의 거리(부호 있음) */
export const laneOffset = (v: number) => { const m = (((v - LANE) % GRID) + GRID) % GRID; return (m > GRID / 2 ? GRID - m : -m) || 0 }
/** 줄이 가까운 축을 고르고, 방향은 줄로 가는 길에 덜 되돌아가게 아무 쪽이나 고른다. */
export const pickCourse = (p: Vec3) => (Math.abs(laneOffset(p.z)) <= Math.abs(laneOffset(p.x)) ? 0 : 1) + (Math.random() < 0.5 ? 0 : 2)
/** 줄에서 벗어나 있으면 먼저 줄 쪽으로, 줄 위라면 course로 간다. */
export function laneHeading(course: number, p: Vec3): number {
  const off = laneOffset(course % 2 === 0 ? p.z : p.x)
  if (Math.abs(off) <= LANE_SLACK) return course
  return course % 2 === 0 ? (off > 0 ? 1 : 3) : off > 0 ? 0 : 2
}

/**
 * 천장 가까이까지 올라가 곧게 파며 나아간다. to가 있으면 그 위쪽(가로 24칸 안)까지, 없으면 정해 둔 방향으로 요새가 보일 때까지.
 * 용암에 막히면 돌아가고, 여러 번 막히면 방향을 바꾼다.
 */
async function travel(ctx: Ctx, to?: Vec3) {
  const { bot, memory } = ctx
  const seen = () => !to && findBlocks(ctx, ['nether_bricks'], SIGHT, undefined, 1).length > 0
  for (let i = 0, detours = 0; i < 40; i++) {
    const p = bot.entity.position.clone()
    const left = to?.minus(p)
    if (left && Math.hypot(left.x, left.z) < 24) return
    const h = left ? DIRS.reduce((best, v, n) => (v.dot(left) > DIRS[best].dot(left) ? n : best), 0) : laneHeading(memory.course ??= pickCourse(p), p)
    const d = DIRS[h]
    const y = feet(bot).y
    const dy = y < TRAVEL_Y - 4 ? 1 : y > TRAVEL_Y + 8 ? -1 : 0
    if (!dy && await dash(ctx, d, left ? Math.min(24, Math.ceil(left.dot(d))) : 24, () => false) > 0) { if (seen()) return; continue }
    if (dy === 1 && await climb(ctx, h)) continue
    let moved = false
    for (const step of new Set([dy, 1, 0, -1])) if (!moved) moved = await tunnelStep(ctx, d, step as -1 | 0 | 1)
    if (moved) { if (i % 8 === 7 && seen()) return; continue }
    // 용암 웅덩이나 동굴에 막혔다. 길찾기로 너머까지 돌아가고, 안 되면 옆으로 크게 비킨다
    await attempt(goTo(ctx, new goals.GoalNearXZ(p.x + d.x * 20, p.z + d.z * 20, 4), 20_000))
    if (bot.entity.position.minus(p).dot(d) > 6) continue
    if (await dash(ctx, DIRS[(h + side + 4) % 4], 12, () => false) < 3) side = -side as 1 | -1
    if (++detours >= 4) { if (!to) memory.course = (h + side + 4) % 4; return }
  }
}
let side: 1 | -1 = 1

/** 바위 속으로만 한 칸 오른다. 위가 비었으면 바위 속에서 옆으로 옮겨 다시 오를 곳을 찾는다. 길이 없으면 false. */
async function climb(ctx: Ctx, h: number): Promise<boolean> {
  const { bot } = ctx
  if (fillerCount(bot) < FILLER_WANT) await attempt(gatherFiller(ctx, FILLER_WANT))
  const from = feet(bot)
  walked = [...walked.slice(-200), String(from)]
  for (const dy of [1, 0] as const) for (const turn of [0, 1, 3, 2]) {
    const dir = DIRS[(h + turn) % 4]
    if (walked.includes(String(from.plus(dir).offset(0, dy, 0))) || !inRock(bot, from, dir, dy)) continue
    if (await tunnelStep(ctx, dir, dy)) {
      // 트인 곳에서 막 들어왔으면 따라오지 못하게 등 뒤를 막는다
      for (const p of openings(bot)) if (p.minus(feet(bot)).dot(dir) < 0) await attempt(placeFiller(ctx, p))
      return true
    }
  }
  return false
}
let walked: string[] = []
const FILLER_WANT = 12

/** 벽돌은 보이는데 스포너가 아직 안 보인다. 안 가 본 쪽 벽돌로 다가가며 청크를 더 읽는다. */
async function searchFortress(ctx: Ctx, bricks: Vec3[]) {
  const { bot, memory, log } = ctx
  const fresh = bricks.filter((p) => memory.explored.every((q) => Math.hypot(q.x - p.x, q.z - p.z) > 40))
  const target = fresh[0]
  if (!target) {
    for (const p of bricks) memory.ban(p, 30 * 60_000)
    log.event('fortress', { pos: feet(bot) }, '이 요새에는 스포너가 없음, 다른 곳을 찾음')
    return
  }
  log.event('fortress', { pos: target }, `네더 요새로 이동 @ ${target} (${Math.round(target.distanceTo(bot.entity.position))}칸)`)
  await travel(ctx, target)
  if (Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z) > 40) return
  memory.explored.push(target)
}

/** 스포너 곁 벽감에 자리를 잡고 나오는 블레이즈를 잡아 막대를 줍는다. */
async function farm(ctx: Ctx, spawner: Vec3) {
  const { bot, log, memory } = ctx
  if (Math.hypot(spawner.x - bot.entity.position.x, spawner.z - bot.entity.position.z) > 24) return travel(ctx, spawner)
  if (!atPost(bot, memory.post)) {
    const post = memory.post ?? findPost(ctx, spawner)
    if (!post) { await tunnelTo(ctx, spawner, 5, { maxSteps: 60 }); throw new SkillFailed('스포너 곁에 자리 잡을 곳이 없음') }
    if (!memory.post) log.event('fortress', { pos: post.cell }, `블레이즈 스포너 ${spawner} 곁 벽감으로 @ ${post.cell}`)
    memory.post = post
    if (!(await attempt(takePost(ctx, post)))) { memory.ban(post.cell); memory.post = null; return }
  }
  await holdPost(ctx, memory.post!, () => rods(ctx) >= BLAZE_RODS, 60_000)
}
