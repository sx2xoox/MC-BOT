import type { Entity } from 'prismarine-entity'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { toolTier } from '../core/items.ts'
import { pickup } from './blocks.ts'
import { attacked } from './combat.ts'
import { count, equipWeapon } from './inventory.ts'
import { distance, goals, goNear } from './move.ts'
import { tunnelTo } from './tunnel.ts'

/** 고기를 주는 동물과 사냥 가치(고기 개수). 양은 침대용 양털 때문에 가산점. */
const PREY: Record<string, number> = { cow: 2, pig: 2, sheep: 2, chicken: 1, mooshroom: 2, rabbit: 0.5 }

export function findPrey(ctx: Ctx, radius = 64): Entity | undefined {
  const { bot, memory } = ctx
  const wool = count(bot, (n) => n.endsWith('_wool'))
  const feathers = count(bot, 'feather') // 화살 깃은 여기서 모아 두지 않으면 나중에 닭을 따로 찾아야 한다
  const cost = (e: Entity) => e.position.distanceTo(bot.entity.position) - 6 * PREY[e.name!] - (e.name === 'sheep' && wool < 18 ? 12 : 0) - (e.name === 'chicken' && feathers < 3 ? 20 : 0)
  return Object.values(bot.entities)
    // 새끼는 고기를 주지 않는다 (히트박스가 성체의 절반)
    .filter((e) => PREY[e.name ?? ''] && !isBaby(ctx, e) && !memory.banned(`prey${e.id}`) && e.position.distanceTo(bot.entity.position) < radius)
    .sort((a, b) => cost(a) - cost(b))[0]
}

function isBaby(ctx: Ctx, e: Entity): boolean {
  const keys = ctx.bot.registry.entitiesByName[e.name!]?.metadataKeys as string[] | undefined
  const index = keys?.indexOf('baby') ?? -1
  return index >= 0 && (e.metadata as unknown[])[index] === true
}

const HUNGRY = 12
/** 동물 한 마리를 쫓아가 잡고 드롭을 줍는다. */
export async function hunt(ctx: Ctx, prey: Entity, wanted = (n: string) => !/leather|hide|foot/.test(n)) {
  const { bot } = ctx
  // 멀리서 움직이는 목표를 쫓으면 경로를 끝없이 다시 짜므로, 가까워질 때까지는 고정 좌표로 이동한다
  for (let i = 0; i < 3 && bot.entities[prey.id] && distance(bot, prey.position) > 10; i++) {
    // 바닷가 절벽 밑에서는 길찾기가 답을 내지 못해, 스무 칸 앞의 양 떼를 두고 굶는다. 배가 고프면 턱을 파고 곧장 간다
    const reached = await attempt(goNear(ctx, prey.position.floored(), 5, bot.food <= HUNGRY ? 10_000 : 30_000)) ||
      (bot.food <= HUNGRY && await attempt(tunnelTo(ctx, prey.position.floored(), 5, { maxSteps: 90 })))
    if (!reached) {
      ctx.memory.ban(`prey${prey.id}`, 120_000)
      throw new SkillFailed(`${prey.name}에게 접근 불가`)
    }
  }
  await equipWeapon(ctx)
  const cooldown = toolTier(bot.heldItem?.name ?? '', 'sword') >= 0 ? 640 : 1100
  bot.pathfinder.setMovements(ctx.moves.travel)
  bot.pathfinder.thinkTimeout = 3000
  bot.pathfinder.setGoal(new goals.GoalFollow(prey, 1), true)
  const deadline = Date.now() + 20_000
  let lastHit = 0
  try {
    while (bot.entities[prey.id]?.isValid) {
      if (Date.now() > deadline) {
        ctx.memory.ban(`prey${prey.id}`, 120_000)
        throw new SkillFailed(`${prey.name} 추격 실패`)
      }
      if (bot.entity.position.distanceTo(prey.position) < 3.2 && Date.now() - lastHit > cooldown && !bot.pathfinder.isMining()) {
        await equipWeapon(ctx)
        await bot.lookAt(prey.position.offset(0, (prey.height ?? 1) * 0.6, 0), true)
        bot.attack(prey)
        lastHit = Date.now()
        attacked.set(prey.id, lastHit)
      }
      await ctx.sleep(50)
    }
  } finally { bot.pathfinder.setGoal(null) }
  await ctx.sleep(600) // 사망 애니메이션이 끝나야 드롭이 생긴다
  await pickup(ctx, 7, wanted, 8000)
}
