import type { Bot } from 'mineflayer'
import { meta } from '../core/compat.ts'
import type { Entity } from 'prismarine-entity'
import type { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { toolTier } from '../core/items.ts'
import { pickFood } from './eat.ts'
import { dig, safeToOpen, sealSelf } from './blocks.ts'
import { bestWeapon, equipWeapon, fillerCount, hasShield } from './inventory.ts'
import { atCell, inDen, regain } from './den.ts'
import { fleeFrom, goals } from './move.ts'
import { inRock, tunnelAlong, tunnelStep } from './tunnel.ts'
import { badDrop, dimensionOf, DIRS, at, clearLine, feet, HARMFUL, isEnclosed, isLiquid, isPassable, isSolid, openings } from './world.ts'

/** 이름 → 위협으로 보는 거리. 중립 몹(엔더맨·좀비 피글린 등)은 일부러 뺐다. */
const HOSTILE: Record<string, number> = {
  zombie: 8, husk: 8, drowned: 7, zombie_villager: 8, skeleton: 14, stray: 14, bogged: 14, creeper: 8, spider: 7, cave_spider: 7,
  witch: 10, silverfish: 5, slime: 6, phantom: 8, pillager: 14, vindicator: 10, ravager: 14, vex: 8, endermite: 5, breeze: 10, warden: 20,
  blaze: 16, ghast: 32, magma_cube: 7, hoglin: 10, zoglin: 10, piglin: 10, piglin_brute: 12, wither_skeleton: 9,
}
const RANGED = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'witch', 'blaze', 'ghast'])
/** 1단계 장비로는 싸우면 안 되는 몹 */
const AVOID = new Set(['ravager', 'warden', 'vindicator', 'pillager', 'breeze', 'ghast', 'hoglin', 'zoglin', 'piglin_brute', 'wither_skeleton', 'enderman'])
export const armorPieces = (bot: Bot) => [5, 6, 7, 8].filter((slot) => bot.inventory.slots[slot]).length
/** 이 체력 이하면 물러난다. 갑옷이 없으면 크리퍼 한 방·화살 몇 대에 죽으므로 더 일찍 빠진다. */
export const lowHp = (bot: Bot) => (armorPieces(bot) >= 2 ? 8 : 12)

/** 삼지창 드라운드는 20칸 밖에서 한 번에 8을 깎는다. */
const hasTrident = (e: Entity) => e.name === 'drowned' && e.heldItem?.name === 'trident'
/** 엔더맨은 건드리지 않으면 무해하지만, 눈이 마주쳐 화나면 한 번에 6을 깎아 4초 만에 죽인다. 화난 것만 적으로 본다. */
/** 높은 기둥 위에서 일부러 화나게 한 엔더맨은 닿지 못하므로 위협으로 치지 않는다 */
let luringUntil = 0
export const setLuring = (ms: number) => { luringUntil = ms && Date.now() + ms }
/** 침대를 연달아 터뜨리는 동안에는 옮겨붙은 불을 참는다 */
let bracingUntil = 0
export const setBracing = (ms: number) => { bracingUntil = Date.now() + ms }
export const isBracing = () => Date.now() < bracingUntil
export const angryEnderman = (e: Entity) => Date.now() > luringUntil && enragedAtMe(e)
export const enraged = (e: Entity) => e.name === 'enderman' && meta(e, 17) === true
/**
 * 나에게 화난 엔더맨인가. 드래곤 날개에 맞아 드래곤에게 화난 놈도 겉보기는 같다. 그런 놈을 건드리면 그때부터 정말 나를 쫓는다.
 * 쳐다봐서 화난 놈은 서버가 따로 표시해 주고, 나머지는 내가 때렸거나 나를 때린 놈만 친다.
 */
export const enragedAtMe = (e: Entity) => enraged(e) && (!tellsAssailant || meta(e, 18) === true || attacked.has(e.id) || hitMe.has(e.id))
/** 나를 때린 놈과 그것을 기억할 시각. 피글린은 30초쯤이면 잊는다 */
const hitAt = new Map<number, number>()
const FORGET_MS = 35_000
const blame = (id: number, name?: string) => hitAt.set(id, name === 'piglin' ? Date.now() + FORGET_MS : Infinity)
const hitMe = { has: (id: number) => (hitAt.get(id) ?? 0) > Date.now() }
/** 누가 때렸는지 알려 주는 버전인가(1.19.4부터). 아니면 화난 놈은 다 나에게 화난 것으로 본다 */
let tellsAssailant = false
/** 누가 나를 때렸는지 적어 둔다 */
export function attachAssailants(bot: Bot): () => void {
  const note = (p: { entityId: number; sourceCauseId: number }) => { if (p.entityId === bot.entity?.id && p.sourceCauseId > 0) blame(p.sourceCauseId - 1, bot.entities[p.sourceCauseId - 1]?.name) }
  tellsAssailant = bot.registry.version['>=']('1.19.4')
  bot._client.on('damage_event', note)
  // 옛 서버는 누가 때렸는지 알려 주지 않는다. 맞은 순간 곁에 붙어 있던 놈으로 친다
  const guess = (e: Entity) => {
    if (tellsAssailant || e !== bot.entity) return
    const near = Object.values(bot.entities).filter((m) => m !== bot.entity && m.position.distanceTo(bot.entity.position) < 3.5)
    // 금을 걸치고 피글린 틈에 서 있다 호글린에게 받히거나 불에 데었을 때 피글린을 탓해 치면 무리 전체가 적이 된다
    const other = near.some((m) => (m.name ?? '') in HOSTILE && m.name !== 'piglin') || ((Number(meta(bot.entity, 0)) || 0) & 1) === 1 || !bot.entity.onGround
    for (const m of near) if (GRUDGING.test(m.name ?? '') && !(m.name === 'piglin' && gilded(bot) && other)) blame(m.id, m.name)
  }
  bot.on('entityHurt', guess)
  return () => { bot.removeListener('entityHurt', guess); bot._client.removeListener('damage_event', note) }
}
/** 포탈 방의 좀벌레는 하나하나 상대하면 끝이 없다. 한 번에 1밖에 못 깎으므로 체력이 넉넉하면 무시하고 할 일을 한다 */
let brushingUntil = 0
export const brushOff = (bot: Bot, ms = 3000) => { brushingUntil = bot.health > 11 ? Date.now() + ms : 0 }
/** 먼저 덤비지 않지만 새끼 곁이나 맞은 뒤에는 쫓아와 때리는 동물. 나를 때린 놈만 적으로 친다 */
const GRUDGING = /^(polar_bear|wolf|llama|trader_llama|panda|goat|zombified_piglin|piglin)$/
const grudge = (e: Entity) => hitMe.has(e.id) && GRUDGING.test(e.name ?? '')
/** 금을 걸쳤는가. 피글린은 금을 걸친 사람을 건드리지 않는다 */
export const gilded = (bot: Bot) => [5, 6, 7, 8].some((slot) => bot.inventory?.slots[slot]?.name.startsWith('golden_'))
/** 금을 신기 전에 화난 피글린은 30초 동안 금을 보고도 덤빈다 */
const GRUDGE_MS = 35_000
let gildedAt: number | null = null
/** 금을 캐서 피글린을 화나게 했다. 그때부터 다시 센다 */
export const offend = () => { gildedAt = Date.now() }
export const truced = () => gildedAt !== null && Date.now() - gildedAt > GRUDGE_MS
/** 금을 걸친 채로 있는지 살핀다. 다시 접속했을 때 이미 신고 있었으면 화난 놈이 없는 것으로 본다 */
let watched = false
let bareSince: number | null = null
const BARE_MS = 2000
function watchGold(bot: Bot) {
  // 가방을 다시 받는 순간에는 신은 것도 잠깐 비어 보인다. 그때 휴전이 깨졌다고 치면 내가 먼저 때려 무리 전체가 덤빈다
  if (gilded(bot)) { gildedAt ??= watched ? Date.now() : 0; bareSince = null }
  else if (Date.now() - (bareSince ??= Date.now()) > BARE_MS || gildedAt === null) gildedAt = null
  watched = true
}
const peaceful = (e: Entity) => truced() && e.name === 'piglin' && !hitMe.has(e.id)
const rangeOf = (e: Entity) => (peaceful(e) ? 0 : e.name === 'silverfish' && Date.now() < brushingUntil ? 0 : hasTrident(e) ? 18 : angryEnderman(e) ? 16 : HOSTILE[e.name ?? ''] ?? (grudge(e) ? 12 : 0))
export const isHostile = (e: Entity) => ((e.name ?? '') in HOSTILE && !peaceful(e)) || grudge(e) || angryEnderman(e)

const eye = (bot: Bot) => bot.entity.position.offset(0, 1.62, 0)
const dist = (bot: Bot, e: Entity) => bot.entity.position.distanceTo(e.position)
export const visible = (bot: Bot, e: Entity) =>
  clearLine(bot, eye(bot), e.position.offset(0, (e.height || 1.8) * 0.85, 0)) || clearLine(bot, eye(bot), e.position.offset(0, 0.3, 0))

/** 낮의 거미는 먼저 공격하지 않는다. */
const provoked = (bot: Bot, e: Entity) => !/^(cave_)?spider$/.test(e.name ?? '') || e.name === 'cave_spider' ||
  bot.time.timeOfDay > 12500 || at(bot, feet(bot))!.skyLight < 8 || dist(bot, e) < 2.5

/** 턱이나 벽 때문에 서로 닿지 못하는 적 → 이 시각까지 무시. 3칸 안으로 들어오면 다시 상대한다. */
const ignored = new Map<number, number>()
const STANDOFF_MS = 5000
/** 쪼개진 작은 마그마 큐브는 한 대면 죽는다. 수에 밀려 달아나면 등만 물린다 */
const frail = (e: Entity) => e.name === 'magma_cube' && Number(meta(e, 16) ?? 1) <= 2
let lastSwing = 0
let regainAt = 0
/** 사이를 막던 것을 치웠으면 다시 상대한다 */
export const endStandoffs = () => ignored.clear()

export function threats(bot: Bot, scale = 1): Entity[] {
  // 사방을 막았으면 틈으로 보이는 적은 위협이 아니다. 같은 칸까지 들어온 적만 상대한다
  watchGold(bot)
  const sealed = isEnclosed(bot)
  return Object.values(bot.entities)
    .filter((e) => {
      const range = rangeOf(e)
      if ((ignored.get(e.id) ?? 0) > Date.now() && dist(bot, e) > 3) return false
      return range > 0 && e.isValid && (!sealed || dist(bot, e) < 1.5) && dist(bot, e) <= range * scale && Math.abs(e.position.y - bot.entity.position.y) < 6 && provoked(bot, e) && visible(bot, e)
    })
    .sort((a, b) => danger(bot, a) - danger(bot, b))
}
/** 부풀기 시작한 크리퍼. 1.5초 뒤 터지는데, 방패를 들고 마주 보면 피해가 0이고 등지고 있으면 흉갑을 입고도 17이다. */
const BLAST_RANGE = 7
export const swelling = (bot: Bot) => Object.values(bot.entities)
  .filter((e) => e.name === 'creeper' && e.isValid && meta(e, 16) === 1 && dist(bot, e) < BLAST_RANGE)
  .sort((a, b) => dist(bot, a) - dist(bot, b))[0] as Entity | undefined

/** 부푼 크리퍼가 터지거나 가라앉을 때까지 방패를 들고 마주 본다 */
export async function blockBlast(ctx: Ctx) {
  const { bot } = ctx
  bot.clearControlStates()
  bot.activateItem(true)
  try {
    for (const end = Date.now() + 4000; Date.now() < end;) {
      const bomb = swelling(bot)
      if (!bomb) break
      ctx.check(); ctx.progress()
      await bot.lookAt(bomb.position.offset(0, 1, 0), true)
      await ctx.sleep(50)
    }
  } finally { bot.deactivateItem() }
}

/** 드라운드는 열 칸 밖에서 2초에 한 번 삼지창을 던진다. 바다 밑 깊이 있어도 던지므로 높이는 따지지 않는다 */
const THROW_RANGE = 14, THROW_MS = 2000, RAISE_MS = 700
export const spearman = (bot: Bot) => Object.values(bot.entities)
  .filter((e) => e.isValid && (hasTrident(e) || (e.name === 'drowned' && hitMe.has(e.id) && dist(bot, e) > 4)) && dist(bot, e) < THROW_RANGE && visible(bot, e))
  .sort((a, b) => dist(bot, a) - dist(bot, b))[0] as Entity | undefined
/** 던질 때만 방패로 마주 보고, 그사이에는 가던 쪽으로 계속 헤엄쳐 벗어난다. 팔이 닿게 오면 친다 */
export async function blockSpears(ctx: Ctx) {
  const { bot, memory } = ctx
  const way = DIRS[memory.mineHeading]
  const from = bot.entity.position.clone()
  const seen = new Set(Object.values(bot.entities).filter((e) => e.name === 'trident').map((e) => e.id))
  let thrownAt = 0, guarding = false, swung = 0
  const guard = (on: boolean) => { if (on === guarding) return; if (on) bot.activateItem(true); else bot.deactivateItem(); guarding = on }
  ctx.log.event('spear', { pos: from }, '삼지창을 막으며 벗어남')
  try {
    for (const end = Date.now() + 25_000; Date.now() < end;) {
      ctx.check(); ctx.progress()
      const foe = spearman(bot)
      if (!foe || (bot.oxygenLevel ?? 20) < 5) return
      if (!bot.entity.isInWater && bot.entity.onGround) return // 뭍에서는 적 대응이 맡는다
      // 던지는 놈만 보다가는 곁에 붙은 다른 놈에게 맞아 죽는다
      const close = threats(bot).find((e) => dist(bot, e) <= 3.3)
      for (const e of Object.values(bot.entities)) if (e.name === 'trident' && !seen.has(e.id)) { seen.add(e.id); thrownAt = Date.now() }
      // 던진 것이 날아와 닿을 때까지, 그리고 다음 것을 던지기 조금 전부터
      const since = Date.now() - thrownAt, free = since > RAISE_MS && since < THROW_MS - RAISE_MS / 2
      bot.setControlState('jump', !!bot.entity.isInWater)
      if (close && Date.now() - swung >= swingMs(bot)) {
        await equipWeapon(ctx)
        await bot.lookAt(close.position.offset(0, 1, 0), true)
        bot.attack(close); swung = Date.now(); attacked.set(close.id, swung)
      } else if (free) {
        guard(false)
        await bot.look(Math.atan2(-way.x, -way.z), 0, true)
        bot.setControlState('forward', !!bot.entity.isInWater || !badDrop(bot, feet(bot).plus(way)))
      } else {
        bot.setControlState('forward', false)
        guard(true)
        await bot.lookAt(foe.position.offset(0, 1.5, 0), true)
      }
      await ctx.sleep(50)
    }
  } finally { guard(false); bot.clearControlStates() }
}

/** 몸에 불이 붙은 블레이즈는 3초 뒤 불덩이 셋을 쏜다. 날아오는 불덩이와 쏘기 직전의 블레이즈는 방패로 마주 봐야 피해가 없다. */
const charging = new Map<number, number>()
const CHARGE_MS = 2300
const VOLLEY_MS = 4200
/** 블레이즈는 48칸 밖에서도 쏜다 */
const BLAZE_SIGHT = 48
const flying = new Map<number, number>()
/** chargeRange보다 먼 블레이즈는 쏘려는 기색만으로는 세지 않는다. 불덩이가 날아오는 것을 보고 막아도 늦지 않다. */
export function incoming(bot: Bot, chargeRange = BLAZE_SIGHT): { at: Vec3; close: number; ball: boolean } | undefined {
  const now = Date.now()
  const near = Object.values(bot.entities).filter((e) => e.isValid && dist(bot, e) < BLAZE_SIGHT)
  // 멀어지는 불덩이는 이미 빗나간 것이다
  const ball = near.filter((e) => e.name === 'small_fireball' && dist(bot, e) < 40).filter((e) => {
    const last = flying.get(e.id) ?? Infinity
    flying.set(e.id, dist(bot, e))
    return dist(bot, e) <= last && clearLine(bot, eye(bot), e.position)
  }).sort((a, b) => dist(bot, a) - dist(bot, b))[0]
  if (flying.size > 64) flying.clear()
  if (ball) return { at: ball.position.offset(0, 0.2, 0), close: dist(bot, ball), ball: true }
  const blaze = near.filter((e) => e.name === 'blaze' && dist(bot, e) < chargeRange).filter((e) => {
    if (((Number(meta(e, 16)) || 0) & 1) === 0) { charging.delete(e.id); return false }
    if (!charging.has(e.id)) charging.set(e.id, now)
    const t = now - charging.get(e.id)!
    return t > CHARGE_MS && t < VOLLEY_MS && visible(bot, e)
  }).sort((a, b) => dist(bot, a) - dist(bot, b))[0]
  return blaze && { at: blaze.position.offset(0, 1, 0), close: dist(bot, blaze), ball: false }
}

export const NEAR_CHARGE = 8
/** 세 발이 0.3초 간격으로 온다 */
const VOLLEY_GAP = 350

/** 불덩이가 그칠 때까지 방패를 들고 마주 본다. */
export async function blockVolley(ctx: Ctx) {
  const { bot } = ctx
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  bot.setControlState('sneak', true) // 다리 끝에서 멈추다 미끄러져 떨어지지 않게
  bot.activateItem(true)
  try {
    let last = Date.now()
    for (const end = last + 4000; Date.now() < end;) {
      // 방패는 앞만 막는다. 옆에서 붙은 놈이 있으면 그놈부터 상대한다
      if (threats(bot).some((e) => dist(bot, e) < 4)) return
      const shot = incoming(bot, NEAR_CHARGE)
      if (shot) { last = Date.now(); await bot.lookAt(shot.at, true) }
      else if (Date.now() - last > VOLLEY_GAP) return
      ctx.progress()
      await ctx.sleep(50)
    }
  } finally { bot.deactivateItem(); bot.setControlState('sneak', false) }
}

/** 가까울수록, 크리퍼일수록 먼저 상대한다. */
const danger = (bot: Bot, e: Entity) => dist(bot, e) - (e.name === 'creeper' ? 4 : 0)

export const swingMs = (bot: Bot) => {
  const name = bot.heldItem?.name ?? ''
  return toolTier(name, 'sword') >= 0 ? 640 : toolTier(name, 'axe') >= 0 ? 1150 : 300
}

/** 위협이 사라지거나 enough가 참이 될 때까지 싸우거나 도망친다. */
export async function defend(ctx: Ctx, enough: (foes: Entity[]) => boolean = () => false) {
  const { bot } = ctx
  let lastHit = 0
  let shielding = false, raisedAt = 0, fleeing = false
  let chasing: number | null = null
  const shield = (on: boolean) => {
    if ((on === shielding && !(on && Date.now() - raisedAt > 400)) || (on && !hasShield(bot))) return
    // 다른 동작이 끼면 들었다고 여기는 사이 방패가 내려가 있다. 이미 들고 있으면 서버가 무시하므로 거듭 든다
    if (on) { bot.activateItem(true); raisedAt = Date.now() } else bot.deactivateItem()
    shielding = on
  }
  const stopChase = () => { if (chasing !== null) { bot.pathfinder.setGoal(null); chasing = null } }
  const chase = (e: Entity) => {
    if (chasing === e.id) return
    bot.pathfinder.setMovements(ctx.moves.combat)
    bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true)
    chasing = e.id
  }

  const first = threats(bot)[0]
  if (first && !swelling(bot) && pointless(bot, first)) { ignored.set(first.id, Date.now() + 30_000); return }
  if (!swelling(bot)) await equipWeapon(ctx)
  const started = Date.now()
  const healthAt = bot.health
  try {
    while (Date.now() - started < 30_000) {
      ctx.check()
      ctx.progress()
      // 뛰거나 밀려 잠깐 떠도 풀지 않는다. 내려앉는 순간 덴다
      bot.setControlState('sneak', [0, 1].some((y) => at(bot, feet(bot).offset(0, -1 - y, 0))?.name === 'magma_block'))
      const bomb = hasShield(bot) && swelling(bot)
      if (bomb) {
        stopChase(); shield(true)
        bot.setControlState('back', false)
        await bot.lookAt(bomb.position.offset(0, 1, 0), true)
        await ctx.sleep(50)
        continue
      }
      const fuse = !bomb && swelling(bot)
      const way = fuse ? escapeYaw(bot, fuse) : null
      if (way !== null) {
        // 방패가 없으면 터지기 전에 달려 벗어난다. 7칸 밖이면 부풀던 것도 가라앉는다
        stopChase(); fleeing = true
        bot.setControlState('back', false)
        await bot.look(way, 0, true)
        bot.setControlState('forward', true); bot.setControlState('sprint', true)
        bot.setControlState('jump', bot.entity.onGround && stepUp(bot, way))
        await ctx.sleep(50)
        continue
      }
      if (fleeing) { fleeing = false; bot.clearControlStates() }
      const shot = hasShield(bot) && incoming(bot)
      const inReach = Date.now() - lastHit >= swingMs(bot) && threats(bot).some((e) => dist(bot, e) <= 3.3)
      if (shot && !(inReach && !(shot.ball && shot.close < 6))) { // 칼이 닿는 놈이 있으면 쏘기 전에 때리는 편이 낫다
        stopChase(); shield(true)
        bot.setControlState('back', false)
        await bot.lookAt(shot.at, true)
        await ctx.sleep(50)
        continue
      }
      const list = threats(bot, 1.25)
      const foe = list[0]
      if (!foe || enough(list)) return
      const weapon = bestWeapon(bot)
      const armed = !!weapon && (toolTier(weapon.name, 'sword') >= 0 || toolTier(weapon.name, 'axe') >= 0)
      const d = dist(bot, foe)

      // 스포너 방의 바닥 속 자리에는 한꺼번에 덤비지 못하니 수를 따지지 않는다. 나을 길이 없으면 숨어 봐야 그대로다
      const inside = inDen(bot, ctx.memory.den)
      // 엔더맨은 정면에서 방패로 다 막힌다. 달아나 숨으면 계속 쫓아오므로 둘까지는 맞선다
      const duel = foe.name === 'enderman' && armed && hasShield(bot) && bot.health > 7 && list.filter((e) => e.name === 'enderman').length <= 2
      const outmatched = (AVOID.has(foe.name!) && !duel) || (hasTrident(foe) && (d > 6 || bot.health < 14)) ||
        (foe.name === 'drowned' && bot.entity.isInWater && d > 3) || (inside ? bot.health <= lowHp(bot) && canHeal(bot) : bot.health <= lowHp(bot) || list.filter((e) => !frail(e)).length > manageable(bot)) ||
        (!armed && (foe.name === 'creeper' || RANGED.has(foe.name!) || bot.health < 12))
      // 아래층이나 벽 너머의 호글린처럼 서로 닿지 못하는 적이면, 달아날 길만 찾다 몇 분을 쓴다. 그동안 다치지 않았으면 두고 간다
      if (outmatched && d > 3 && bot.health >= healthAt && Date.now() - started > STANDOFF_MS * 2.5) { ignored.set(foe.id, Date.now() + 30_000); continue }
      if (outmatched && !(armed && !AVOID.has(foe.name!) && Date.now() < corneredUntil)) {
        stopChase(); shield(false); bot.clearControlStates()
        await retreat(ctx, foe)
        await equipWeapon(ctx)
        await ctx.sleep(50) // 즉시 끝나는 후퇴가 반복돼도 연결 유지 등 다른 처리가 돌 수 있게
        continue
      }

      // 막대를 줍다 방 한복판에 남았으면, 다쳤거나 한동안 못 때렸을 때 바닥 속 자리로 돌아간다
      const den = ctx.memory.den
      if (inside && den && !atCell(bot, den) && d > 3 && Date.now() > regainAt && (bot.health < 14 || Date.now() - lastSwing > 4000)) {
        regainAt = Date.now() + 5000
        stopChase(); shield(false)
        await regain(ctx, den)
        continue
      }

      const standoff = Date.now() - Math.max(started, lastHit)
      if (standoff > STANDOFF_MS * 2.5 && d > 3) { ignored.set(foe.id, Date.now() + 30_000); continue }

      // 엔더맨의 눈을 보며 때리면 순간이동으로 달아난다
      const aim = foe.position.offset(0, foe.name === 'enderman' ? 0.8 : (foe.height || 1.8) * 0.8, 0)
      const ready = Date.now() - lastHit >= swingMs(bot)
      if (d <= 3.4 && ready) {
        stopChase(); shield(true) // 서버는 방패를 든 채 때려도 받아 준다. 내렸다 들면 그 틈에 맞는다
        await bot.lookAt(aim, true)
        bot.attack(foe)
        lastHit = lastSwing = Date.now()
        attacked.set(foe.id, lastHit)
      } else if (foe.name === 'creeper' && standoff < STANDOFF_MS) {
        // 치고 빠지기: 폭발은 3칸 안에서 1.5초가 걸리므로 때린 뒤 바로 거리를 벌린다
        stopChase(); shield(d < 5)
        await bot.lookAt(aim, true)
        bot.setControlState('back', d < 4.2 && !ready && safeBehind(bot))
      } else if (d > 3 && foe.name !== 'enderman') {
        shield(false) // 방패를 들면 느려져 궁수에게 못 붙는다
        chase(foe)
      } else {
        stopChase(); shield(true)
        await bot.lookAt(aim, true)
        bot.setControlState('back', d < 2 && safeBehind(bot))
      }
      await ctx.sleep(50)
    }
  } finally {
    shield(false)
    stopChase()
    bot.clearControlStates()
  }
}

/** 적마다 싸우러 나선 시각들과 그때의 체력 */
const meetings = new Map<number, { at: number[]; health: number }>()
const MEETINGS = 4, MEETING_WINDOW = 40_000
/** 아래층에 있는 적을 보고 물러났다가, 안 보이면 돌아와 다시 보기를 되풀이하고 있는가. 때리지도 맞지도 않았으면 그런 것이다 */
function pointless(bot: Bot, foe: Entity): boolean {
  const now = Date.now(), old = meetings.get(foe.id)
  const at = [...(old?.at ?? []).filter((t) => now - t < MEETING_WINDOW), now]
  if (!old || at.length === 1 || bot.health < old.health || (attacked.get(foe.id) ?? 0) > at[0]) { meetings.set(foe.id, { at: [now], health: bot.health }); return false }
  meetings.set(foe.id, { at, health: old.health })
  if (meetings.size > 200) meetings.clear()
  return at.length >= MEETINGS && dist(bot, foe) > 3
}

/** 지금 장비로 동시에 상대할 수 있는 몹 수 */
function manageable(bot: Bot): number {
  const armor = armorPieces(bot)
  return (armor ? 2 + Math.floor(armor / 2) : 1) + (hasShield(bot) ? 1 : 0) - (bot.health < 12 ? 1 : 0)
}

/** 최근 때린 엔티티 → 처치 판정용 */
export const attacked = new Map<number, number>()

const ahead = (yaw: number, n: number) => ({ x: -Math.sin(yaw) * n, z: -Math.cos(yaw) * n })
/** 바로 앞이 한 칸 턱인가 */
function stepUp(bot: Bot, yaw: number): boolean {
  const d = ahead(yaw, 0.8)
  return isSolid(at(bot, bot.entity.position.offset(d.x, 0.01, d.z).floored()))
}
/** 그 몹에게서 멀어지면서 발 디딜 곳이 가장 멀리 이어진 쪽. 세 칸도 못 가면 null */
function escapeYaw(bot: Bot, foe: Entity): number | null {
  let best: number | null = null, far = 2.9
  for (let i = 0; i < 16; i++) {
    const yaw = (i * Math.PI) / 8
    let y = feet(bot).y, n = 0
    for (; n < 7; n++) {
      const d = ahead(yaw, n + 1)
      const c = bot.entity.position.offset(d.x, 0, d.z).floored()
      const fits = (h: number) => {
        c.y = h
        return [c, c.offset(0, 1, 0)].every((q) => isPassable(at(bot, q)) && !isLiquid(at(bot, q)) && !HARMFUL.has(at(bot, q)?.name ?? '')) &&
          isSolid(at(bot, c.offset(0, -1, 0))) && !HARMFUL.has(at(bot, c.offset(0, -1, 0))!.name)
      }
      const h = [y, y - 1, y + 1, y - 2].find(fits)
      if (h === undefined) break
      y = h
    }
    const d = ahead(yaw, n)
    const gap = bot.entity.position.offset(d.x, 0, d.z).distanceTo(foe.position) - dist(bot, foe) * 0.5
    if (n >= 3 && gap > far) { far = gap; best = yaw }
  }
  return best
}

/** 뒷걸음질해도 낭떠러지·용암으로 떨어지지 않는가 */
function safeBehind(bot: Bot): boolean {
  const yaw = bot.entity.yaw
  const p = bot.entity.position.offset(Math.sin(yaw), 0, Math.cos(yaw)).floored()
  const floor = [1, 2].map((n) => at(bot, p.offset(0, -n, 0))).find((b) => isSolid(b))
  return !!floor && !HARMFUL.has(floor.name) && !isLiquid(at(bot, p)) && !HARMFUL.has(at(bot, p)?.name ?? '')
}

/**
 * 막힌 자리에서 바위 속으로만 파고 나가며 등 뒤를 막는다. 벽 너머가 비어 있는 쪽은 적이 기다리는 동굴이라 뚫지 않는다.
 * 파고 들어갈 바위가 없으면 false.
 */
async function burrowAway(ctx: Ctx, steps = 12): Promise<boolean> {
  const { bot, memory } = ctx
  let moved = 0
  for (; moved < steps && !threats(bot).length; moved++) {
    const from = feet(bot)
    const options = [0, 1, 3, 2].flatMap((turn) => ([0, -1, 1] as const).map((dy) => ({ heading: (memory.mineHeading + turn) % 4, dy })))
    const pick = options.find(({ heading, dy }) => inRock(bot, from, DIRS[heading], dy))
    if (!pick || !(await tunnelStep(ctx, DIRS[pick.heading], pick.dy))) break
    memory.mineHeading = pick.heading
    await attempt(sealSelf(ctx))
  }
  return moved > 0
}

/**
 * 블록으로 몸을 막는다. 못 막으면 도망치고, 도망도 못 가면 싸운다.
 * 숨을 돌리면 체력 회복 인터럽트가 이어받는다.
 */
let seals: { t: number; pos: Vec3 }[] = []

let corneredUntil = 0

async function retreat(ctx: Ctx, foe: Entity) {
  const { bot, memory } = ctx
  memory.markDanger(bot.entity.position)
  // 크리퍼는 시야가 막히면 점화하지 않지만, 이미 가까우면 다 막기 전에 터진다
  // 적이 서 있는 칸에는 서버가 블록을 놓아 주지 않아, 막으려고만 하다가는 맞기만 한다
  const gaps = openings(bot)
  const occupied = Object.values(bot.entities).some((e) => e !== bot.entity && isHostile(e) &&
    gaps.some((p) => Math.abs(e.position.x - p.x - 0.5) < 0.8 && Math.abs(e.position.z - p.z - 0.5) < 0.8 && Math.abs(e.position.y - p.y) < 1.9))
  // 한 칸 막는 데 0.2초쯤 걸린다. 근접 적이 그 안에 닿으면 막다가 둘러싸이므로, 좀비보다 빠른 발로 먼저 거리를 번다
  const melee = threats(bot, 1.25).filter((e) => !RANGED.has(e.name!))
  // 엔더맨은 순간이동하므로 달아나 봐야 등만 맞는다. 붙어 있으면 때려 밀어내고 그 틈에 막는다
  const blink = foe.name === 'enderman'
  const rushed = !blink && gaps.length > 3 && melee.some((e) => dist(bot, e) < 1.5 + gaps.length * 0.7)
  // 드래곤의 연기는 벽을 지나 들어오므로, 분수 둘레에서 갇히면 그대로 죽는다
  const smoky = dimensionOf(bot) === 'the_end' && Math.hypot(bot.entity.position.x, bot.entity.position.z) < 28
  const sealable = !smoky && !occupied && !rushed && (foe.name !== 'creeper' || dist(bot, foe) > 5)
  if (sealable && fillerCount(bot) >= gaps.length && await sealSelf(ctx)) {
    ctx.log.event('shelter', { emergency: true, health: Math.round(bot.health) }, `긴급 밀폐 (체력 ${Math.round(bot.health)})`)
    // 막자마자 다시 나가면 밖에서 기다리던 무리에게 또 맞는다. 저절로 낫는 동안은 안에서 버틴다
    if (blink) await attempt(jab(ctx))
    const crowd = () => Object.values(bot.entities).some((e) => isHostile(e) && e.isValid && dist(bot, e) < 8)
    for (const end = Date.now() + 15_000; Date.now() < end && ((bot.health < 18 && canHeal(bot)) || blink) && isEnclosed(bot) && crowd();) {
      ctx.progress()
      await ctx.sleep(300)
    }
    // 밀폐하면 적이 안 보여 하던 일로 돌아가고, 벽을 뚫자마자 다시 숨는다. 되풀이되면 적 반대쪽으로 굴을 파 멀어진다
    const now = Date.now()
    seals = [...seals.filter((s) => now - s.t < 30_000 && s.pos.distanceTo(bot.entity.position) < 4), { t: now, pos: bot.entity.position.clone() }]
    if (seals.length >= 3 && !inDen(bot, memory.den)) { // 스포너 방은 버리지 않는다
      seals = []
      const away = bot.entity.position.minus(foe.position)
      memory.mineHeading = DIRS.reduce((best, d, i) => (d.dot(away) > DIRS[best].dot(away) ? i : best), 0)
      ctx.log.event('detour', { pos: feet(bot), foe: foe.name }, `숨기를 되풀이해 ${foe.name} 반대쪽으로 굴을 팜`)
      if (!(await burrowAway(ctx))) await attempt(tunnelAlong(ctx, 16, () => 0, () => threats(bot).length > 0))
    }
    return
  }
  if (!blink && (dist(bot, foe) > 3.4 || rushed) && await fleeFrom(ctx, foe, 16, 4000)) return
  corneredUntil = Date.now() + 3000 // 막지도 달아나지도 못하면 싸운다
  await equipWeapon(ctx)
  if (dist(bot, foe) <= 3.4) {
    await bot.lookAt(foe.position.offset(0, 1.2, 0), true)
    bot.attack(foe)
    attacked.set(foe.id, Date.now())
  }
  await ctx.sleep(blink ? 150 : swingMs(bot))
}

/** 물웅덩이 안에서 팔이 닿는 화난 엔더맨을 친다 */
export async function strikeNear(ctx: Ctx) {
  const { bot } = ctx
  const foe = threats(bot, 1.25).find((e) => dist(bot, e) <= 3.3)
  if (!foe || Date.now() - lastSwing < swingMs(bot)) return
  await equipWeapon(ctx)
  await bot.lookAt(foe.position.offset(0, 0.8, 0), true)
  bot.attack(foe)
  lastSwing = Date.now()
  attacked.set(foe.id, lastSwing)
}

const JAB_MS = 40_000, ARM = 2.9
/**
 * 숨은 채로 발 높이 벽 한 칸만 열고, 밖에 붙어 선 화난 엔더맨의 다리를 친다.
 * 엔더맨은 눈높이(2.55칸)에서 이쪽 눈이 보여야 때리므로, 머리 쪽 벽과 지붕이 남아 있으면 맞지 않는다.
 */
export async function jab(ctx: Ctx) {
  const { bot } = ctx
  const cell = feet(bot)
  const men = () => Object.values(bot.entities).filter((e) => e.isValid && enraged(e) && dist(bot, e) < 5)
  const gap = (e: Entity) => {
    const eye = bot.entity.position.offset(0, 1.62, 0)
    return Math.hypot(Math.max(0, Math.abs(e.position.x - eye.x) - 0.3), Math.max(0, Math.abs(e.position.z - eye.z) - 0.3),
      Math.max(0, e.position.y - eye.y, eye.y - e.position.y - 2.9))
  }
  const walls = DIRS.map((d) => cell.plus(d))
  const covered = () => [...walls.map((p) => p.offset(0, 1, 0)), cell.offset(0, 2, 0)].every((p) => isSolid(at(bot, p)))
  let last = 0
  for (const end = Date.now() + JAB_MS; Date.now() < end && men().length && covered() && feet(bot).equals(cell);) {
    ctx.check(); ctx.progress()
    const foe = men().filter((e) => gap(e) <= ARM).sort((a, b) => gap(a) - gap(b))[0]
    if (!foe) { await ctx.sleep(100); continue }
    const way = foe.position.minus(bot.entity.position)
    if (walls.every((p) => isSolid(at(bot, p)))) {
      const slit = walls.filter((p) => safeToOpen(ctx, p)).sort((a, b) => b.minus(cell).dot(way) - a.minus(cell).dot(way))[0]
      if (!slit) return
      await dig(ctx, slit)
      continue
    }
    await bot.lookAt(foe.position.offset(0, 0.3, 0), true)
    if (Date.now() - last >= swingMs(bot)) { await equipWeapon(ctx); bot.attack(foe); last = Date.now(); attacked.set(foe.id, last) }
    await ctx.sleep(50)
  }
}

export const canHeal = (bot: Bot) => bot.food >= 18 || (bot.food < 20 && !!pickFood(bot))
