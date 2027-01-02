import type { Bot } from 'mineflayer'
import type { Interrupt } from '../core/engine.ts'
import type { Entity } from 'prismarine-entity'
import type { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { sealSelf } from '../skills/blocks.ts'
import { choking, escapeSmoke, smokeNear } from '../skills/smoke.ts'
import { menaced, underHead } from '../goals/crystals.ts'
import { NEAR_CHARGE, blockBlast, blockSpears, blockVolley, canHeal, defend, enragedAtMe, incoming, isBracing, lowHp, setLuring, spearman, strikeNear, swelling, threats } from '../skills/combat.ts'
import { canPuddle, puddle } from '../skills/bucket.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { isCatching } from '../skills/landing.ts'
import { fleeFrom } from '../skills/move.ts'
import { canLookDown, canPerch, canStandOff, lookDown, standOff } from '../goals/pearls.ts'
import { holding, inDen } from '../skills/den.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { DIRS, dimensionOf, feet, isEnclosed } from '../skills/world.ts'
import { count, fillerCount, hasShield } from '../skills/inventory.ts'

const WARDEN_RANGE = 26
let wardenRetryAt = 0

/** 워든의 음파는 벽과 방패를 뚫고 한 번에 10을 깎는다. 막지도 싸우지도 말고 사거리(15칸) 밖으로 달아난다. */
export const warden: Interrupt = {
  name: '워든 회피',
  priority: 97,
  should: ({ bot }) => Date.now() > wardenRetryAt && !!nearestWarden(bot),
  async run(ctx) {
    const { bot, memory } = ctx
    const foe = nearestWarden(bot)
    if (!foe) return
    wardenRetryAt = Date.now() + 3000 // 길이 막혀도 다른 대응이 멈추지 않게
    memory.markDanger(bot.entity.position)
    memory.markDanger(foe.position)
    ctx.log.event('warden', { pos: foe.position.floored() }, `워든 발견 (${Math.round(foe.position.distanceTo(bot.entity.position))}칸), 달아남`)
    if (!(await fleeFrom(ctx, foe, 40, 15_000))) {
      const away = bot.entity.position.minus(foe.position)
      memory.mineHeading = DIRS.reduce((best, d, i) => (d.dot(away) > DIRS[best].dot(away) ? i : best), 0)
      await tunnelAlong(ctx, 24, () => 0, () => !nearestWarden(bot))
    }
  },
}
const nearestWarden = (bot: Bot) => bot.nearestEntity((e) => e.name === 'warden' && e.position.distanceTo(bot.entity.position) < WARDEN_RANGE)

/** 크리퍼는 부풀고 1.5초 뒤 터져 한 번에 20을 깎는다. 방패로 마주 보면 피해가 없으므로, 숨이 급하지 않은 한 헤엄치거나 자던 것도 멈추고 막는다 */
export const blast: Interrupt = {
  name: '크리퍼 막기',
  priority: 96,
  should: ({ bot }) => hasShield(bot) && !!swelling(bot) && !isEnclosed(bot) && (bot.oxygenLevel ?? 20) > 4,
  run: blockBlast,
}

/** 헤엄치는 동안에는 숨지도 다가가지도 못해 2초에 한 번씩 7을 맞는다. 땅에서는 적 대응이 맡는다 */
export const spear: Interrupt = {
  name: '삼지창 막기',
  priority: 87,
  should: ({ bot }) => !!bot.entity.isInWater && hasShield(bot) && !isEnclosed(bot) && (bot.oxygenLevel ?? 20) > 8 && !!spearman(bot),
  run: blockSpears,
}

/** 드래곤의 연기는 1초에 6씩 깎는다. 굴을 파든 걷든 무엇을 하던 중이라도 먼저 벗어난다 */
export const smoke: Interrupt = {
  name: '연기 피하기',
  priority: 88,
  should: ({ bot }) => dimensionOf(bot) === 'the_end' && choking(bot) && !isBracing() && !isCatching(bot),
  run: (ctx) => escapeSmoke(ctx, ctx.bot.health > 14 && Math.hypot(ctx.bot.entity.position.x, ctx.bot.entity.position.z) < 20),
}

/** 금 블록을 캐는 방에서 벽을 잠깐 여는 동안, 밖에 보이는 적 때문에 뛰쳐나가지 않는다 */
const walled = (bot: Ctx['bot'], vault: Vec3 | null, foes: Entity[]) =>
  !!vault && feet(bot).equals(vault) && bot.health > 10 && !foes.some((e) => e.name === 'creeper' || e.position.distanceTo(bot.entity.position) < 2)

export const threat: Interrupt = {
  name: '적 대응',
  priority: 80,
  // 스포너로 다가가 방을 두르는 동안은 멀리 있는 적을 쫓지 않는다
  // 드래곤이 덮쳐 오는 동안은 엔더맨보다 그쪽으로 방패를 드는 것이 먼저다
  should: ({ bot, memory }) => { const list = threats(bot); return list.length > 0 && !menaced(bot) && !smokeNear(bot, bot.entity.position) && !holding(bot, memory.den, list) && !walled(bot, memory.vault, list) },
  async run(ctx) {
    if (process.env.DEBUG_BOT) console.debug(`  · 적: ${threats(ctx.bot).slice(0, 4).map((e) => `${e.name}(${e.position.distanceTo(ctx.bot.entity.position).toFixed(0)})`).join(' ')}`)
    // 진주를 모으는 중이면 화난 엔더맨은 피할 것이 아니라 잡을 것이다. 단계로 돌아가 그 자리에 발판을 쌓게 한다
    if (threats(ctx.bot).every((e) => e.name === 'enderman' && e.position.distanceTo(ctx.bot.entity.position) > 8) && canPerch(ctx)) { setLuring(5000); return }
    if (canLookDown(ctx)) return lookDown(ctx)
    if (dimensionOf(ctx.bot) === 'the_end' && threats(ctx.bot).every((e) => e.name === 'enderman')) {
      const unsafe = () => menaced(ctx.bot) || underHead(ctx.bot) || smokeNear(ctx.bot, ctx.bot.entity.position)
      if (canStandOff(ctx) && !unsafe()) { if (await attempt(standOff(ctx, unsafe))) return }
      if (canPuddle(ctx)) {
        let seen = Date.now() // 순간이동으로 잠깐 안 보이는 것은 물러난 것이 아니다
        const over = () => { if (threats(ctx.bot, 1.25).length) seen = Date.now(); return Date.now() - seen > 2500 || unsafe() }
        if (await attempt(puddle(ctx, over, () => strikeNear(ctx)))) return
      }
    }
    // 연기 속에서 싸움을 이어 가면 몇 초 만에 죽는다. 물러나는 일은 드래곤 단계가 맡는다
    await defend(ctx, (foes) => holding(ctx.bot, ctx.memory.den, foes) || smokeNear(ctx.bot, ctx.bot.entity.position) || menaced(ctx.bot))
  },
}

/** 부르는 중이라 적으로 치지 않더라도, 맨땅에서 화난 엔더맨이 팔이 닿는 데 있으면 먹거나 딴 데를 보다 4초 만에 죽는다 */
const grabbed = (bot: Bot) => !!bot.nearestEntity((e) => enragedAtMe(e) && e.position.distanceTo(bot.entity.position) < 4.5 && Math.abs(e.position.y - bot.entity.position.y) < 1.5)

/** 요새로 다가가는 동안에도 멀리서 불덩이가 날아온다. 맞으면 5에 화상 4가 더해지므로 멈춰서 막고 간다. */
export const volley: Interrupt = {
  name: '불덩이 막기',
  priority: 85,
  // 뛰어오르는 중에 조작을 끊으면 다리 옆으로 떨어지므로 발이 닿아 있을 때만 끼어든다
  should: ({ bot }) => dimensionOf(bot) === 'the_nether' && bot.entity.onGround && hasShield(bot) && !isEnclosed(bot) &&
    // 붙은 적이 있으면 그쪽을 봐야 한다
    !threats(bot).some((e) => e.position.distanceTo(bot.entity.position) < 4) && !grabbed(bot) && !!incoming(bot, NEAR_CHARGE),
  run: blockVolley,
}

/** 체력이 낮으면 가능한 한 몸을 숨기고 자연 회복을 기다린다. 회복 수단이 없으면 발동하지 않는다. */
export const recover: Interrupt = {
  name: '체력 회복',
  priority: 70,
  // 스포너 방에서는 여럿이 한꺼번에 쏘면 한 번에 10 넘게 깎이므로 일찍 숨는다
  // 연기 속에서 숨으면 그대로 죽는다. 먼저 벗어나야 한다
  should: ({ bot, memory }) => bot.health <= (inDen(bot, memory.den) ? 12 : lowHp(bot)) && canHeal(bot) && !smokeNear(bot, bot.entity.position) && !isBracing() && !underHead(bot),
  async run(ctx) {
    const { bot } = ctx
    if (fillerCount(bot) >= 4) await attempt(sealSelf(ctx))
    while (bot.health < 15 && canHeal(bot) && !smokeNear(bot, bot.entity.position)) {
      if (bot.food < 18) await eat(ctx, 20)
      ctx.progress()
      await ctx.sleep(400)
    }
  },
}

export const hunger: Interrupt = {
  name: '식사',
  priority: 60,
  // 허기 18 미만이면 자연 회복이 멈추므로, 다쳤을 때는 더 일찍 먹는다
  should: ({ bot, memory }) => (bot.food <= 14 || (bot.health <= (inDen(bot, memory.den) || (dimensionOf(bot) === 'the_nether' && count(bot, (n) => /^(cooked_|bread|baked_)/.test(n)) >= 5) ? 17 : 14) && bot.food < 18)) && !!pickFood(bot) && !grabbed(bot) && !smokeNear(bot, bot.entity.position) && !isBracing() && !underHead(bot),
  run: (ctx) => eat(ctx, 18),
}
