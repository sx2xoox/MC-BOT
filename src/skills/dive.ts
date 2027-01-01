import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { dig, placeFiller } from './blocks.ts'
import { DIRS, at, feet, isLiquid, isSolid } from './world.ts'

/** 바다 밑 땅속으로 들어가는 구멍. floor는 바닥 위의 물 칸이다 */
const RANGE = 40, DEEP = 3, DEEPER = 4, SEA = 62
const DIVE_MS = 150_000, STUCK_MS = 6000
/** 숨(20이 가득, 1초에 1.3씩 준다)이 이만큼 남으면 떠오른다 */
const TIRED = 8
/** 웅크리고 가라앉는 빠르기(틱당) */
const SINK = 0.18

const water = (ctx: Ctx, p: Vec3) => { const b = at(ctx.bot, p); return isLiquid(b) || /kelp|seagrass/.test(b?.name ?? '') }

/** 파고들 바닥. 목표에 가깝고 얕고 단단한 데를 고른다 */
function pickFloor(ctx: Ctx, goal: Vec3): Vec3 | undefined {
  const { bot } = ctx
  let best: { p: Vec3; cost: number } | undefined
  for (let dx = -RANGE; dx <= RANGE; dx += 2) for (let dz = -RANGE; dz <= RANGE; dz += 2) {
    const top = new Vec3(Math.floor(goal.x) + dx, SEA, Math.floor(goal.z) + dz)
    if (!water(ctx, top)) continue
    let y = SEA
    while (y > SEA - 30 && water(ctx, new Vec3(top.x, y, top.z))) y--
    const p = new Vec3(top.x, y + 1, top.z)
    const cost = Math.hypot(dx, dz) + Math.hypot(top.x - bot.entity.position.x, top.z - bot.entity.position.z) * 0.2 + (SEA - y) * 1.5
    if ((best && best.cost <= cost) || ctx.memory.banned(`dive${p}`)) continue
    // 구멍의 벽이 비었거나 흘러내리면 머리 위를 막아도 물이 샌다
    const firm = [1, 2, 3, 4].every((d) => { const b = at(bot, p.offset(0, -d, 0)); return isSolid(b) && !!b!.diggable }) &&
      [1, 2, 3].every((d) => DIRS.every((v) => isSolid(at(bot, p.offset(0, -d, 0).plus(v)))))
    if (firm) best = { p, cost }
  }
  return best?.p
}

/** 기록용: 둘레에 남은 물 */
const drips = ({ bot }: Ctx) => [3, 2, 1, 0, -1].flatMap((y) => [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => feet(bot).offset(x, y, z)))).filter((p) => isLiquid(at(bot, p))).map((p) => `${p}=${at(bot, p)!.getProperties().level}`).join(' ')
let started: Vec3 | undefined
/** 물 위에서 바닥으로 잠수해 세 칸을 파고 머리 위를 막는다. 숨이 모자라면 떠올라 쉬고 이어서 한다. 마른 땅속에 들면 true */
export async function diveIn(ctx: Ctx, goal: Vec3): Promise<boolean> {
  const { bot, memory, log } = ctx
  // 파다 만 구멍이 있으면 이어서 판다
  // 이미 물 찬 구덩이에 들어와 있으면 그 자리에서 한 칸만 더 파고 막는다
  const here = feet(bot)
  const pit = water(ctx, here) && DIRS.every((d) => isSolid(at(bot, here.plus(d)))) && [1, 2].every((d) => isSolid(at(bot, here.offset(0, -d, 0))))
  const floor = pit ? here.offset(0, DEEP - 1, 0) : started && Math.hypot(started.x - goal.x, started.z - goal.z) < RANGE * 1.5 && !memory.banned(`dive${started}`) ? started : pickFloor(ctx, goal)
  if (!floor) return false
  started = floor
  log.event('dive', { pos: floor }, `바다 밑 땅속으로 잠수 @ ${floor} (깊이 ${SEA - floor.y + 1})`)
  const air = () => bot.oxygenLevel ?? 20
  const headWet = () => isLiquid(at(bot, bot.entity.position.offset(0, 1.62, 0).floored()))
  const breath = setInterval(() => { if (air() <= TIRED && headWet()) bot.stopDigging() }, 100)
  let inside = false, rising = air() < 19, traced = 0, nearest = Infinity, nearAt = Date.now()
  try {
    for (const end = Date.now() + DIVE_MS; Date.now() < end;) {
      ctx.check(); ctx.progress()
      memory.divingUntil = Date.now() + 8000
      const pos = bot.entity.position
      const dx = floor.x + 0.5 - pos.x, dz = floor.z + 0.5 - pos.z, off = Math.hypot(dx, dz)
      if (air() <= TIRED && headWet()) rising = true
      if (process.env.DEBUG_BOT && Date.now() - traced > 2000) { traced = Date.now(); console.debug(`  · 잠수 ${pos} 숨 ${air()} 떠오름 ${rising} 땅 ${bot.entity.onGround}`) }
      if (rising && !headWet() && air() >= 19) rising = false
      if (rising || off < nearest - 0.3) { nearest = Math.min(nearest, off); nearAt = Date.now() }
      // 얕은 물에서는 턱에 걸려 더 못 간다. 다른 자리를 고른다
      if (off > 0.3 && Date.now() - nearAt > STUCK_MS) break
      const steer = off > 0.15
      if (steer) await bot.look(Math.atan2(-dx, -dz), 0, true)
      bot.setControlState('forward', steer)
      bot.setControlState('jump', rising || (off > 1 && pos.y < SEA + 0.4))
      if (rising || off > 0.3) { await ctx.sleep(50); continue }
      const f = feet(bot), under = f.offset(0, -1, 0)
      if (f.y <= floor.y - DEEP) {
        bot.clearControlStates()
        // 덜 가라앉았으면 머리가 뚜껑 자리에 걸려 서버가 놓아 주지 않는다
        if (pos.y - f.y > 0.15) { bot.entity.velocity.y = Math.min(bot.entity.velocity.y, -SINK); await ctx.sleep(50); continue }
        const lid = f.offset(0, 2, 0)
        await attempt(placeFiller(ctx, lid))
        if (!isSolid(at(bot, lid))) { await ctx.sleep(50); continue }
        for (let t = 0; t < 120 && (headWet() || isLiquid(at(bot, feet(bot)))); t++) { ctx.progress(); await ctx.sleep(50) }
        if (!headWet()) {
          if (process.env.DEBUG_BOT) console.debug(`  · 잠수 막음 ${bot.entity.position} 둘레의 물 ${drips(ctx)}`)
          inside = true; started = undefined
          // 바로 옆으로 파면 바닥 한 겹이 무너져 물이 도로 들어온다. 곧장 더 내려간 뒤에 길을 낸다
          for (let n = 0; n < DEEPER; n++) {
            const next = feet(bot).offset(0, -1, 0), y = bot.entity.position.y
            if (!isSolid(at(bot, next)) || !isSolid(at(bot, next.offset(0, -1, 0))) || [next, ...DIRS.map((v) => next.plus(v))].some((p) => isLiquid(at(bot, p)))) break
            if (!(await attempt(dig(ctx, next)))) break
            for (let t = 0; t < 20 && bot.entity.position.y > y - 0.9; t++) await ctx.sleep(50)
          }
          if (process.env.DEBUG_BOT) console.debug(`  · 잠수 끝 ${bot.entity.position} 둘레의 물 ${drips(ctx)}`)
          return true
        }
        rising = true
        await attempt(dig(ctx, lid))
        await ctx.sleep(50)
        continue
      }
      if (!bot.entity.onGround || !isSolid(at(bot, under)) || pos.y - f.y > 0.05) { // 떠 있는 채로 캐면 다섯 배 느리다
        bot.entity.velocity.y = Math.min(bot.entity.velocity.y, -SINK); await ctx.sleep(50); continue }
      bot.clearControlStates()
      await attempt(dig(ctx, under))
      await ctx.sleep(50)
    }
    memory.ban(`dive${floor}`, 10 * 60_000)
    return false
  } finally { clearInterval(breath); bot.clearControlStates(); memory.divingUntil = inside ? 0 : Date.now() + 5000 } // 끊겨도 숨 쉬러 멀리 헤엄쳐 가지 않고 이어서 한다
}
