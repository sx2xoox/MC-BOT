import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import { Vec3 } from 'vec3'

export const DIRS = [new Vec3(1, 0, 0), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(0, 0, -1)]
export const FACES = [new Vec3(0, -1, 0), ...DIRS, new Vec3(0, 1, 0)]

const AIR = new Set(['air', 'cave_air', 'void_air'])
const LIQUID = new Set(['water', 'lava', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass'])
/** 밟거나 들어가면 다치는 블록 */
export const HARMFUL = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'powder_snow', 'campfire', 'soul_campfire', 'wither_rose'])

/** 소울 샌드·흙길·상자는 윗면이 한 칸보다 조금 낮다. 그 위에 서면 좌표만으로는 발이 블록 속에 있는 것이 된다 */
const LOW_TOP = /^(soul_sand|mud|farmland|dirt_path|honey_block|chest|trapped_chest|ender_chest)$/
export function feet(bot: Bot): Vec3 {
  const p = bot.entity.position.offset(0, 0.01, 0), cell = p.floored()
  return p.y - cell.y > 0.85 && LOW_TOP.test(bot.blockAt(cell, false)?.name ?? '') ? cell.offset(0, 1, 0) : cell
}
export const at = (bot: Bot, p: Vec3): Block | null => bot.blockAt(p, false)
export const isAir = (b: Block | null) => !!b && AIR.has(b.name)
export const isLava = (b: Block | null) => b?.name === 'lava'
export const isLiquid = (b: Block | null) => !!b && LIQUID.has(b.name)
export const isSolid = (b: Block | null) => !!b && b.boundingBox === 'block'
/** 몸이 통과할 수 있는 안전한 칸 */
export const isPassable = (b: Block | null) => !!b && b.boundingBox === 'empty' && !isLiquid(b) && !HARMFUL.has(b.name)
export const center = (p: Vec3) => p.offset(0.5, 0.5, 0.5)

export const exposed = (bot: Bot, p: Vec3) => FACES.some((f) => isAir(at(bot, p.plus(f))))
export const touchesLava = (bot: Bot, p: Vec3) => FACES.some((f) => isLava(at(bot, p.plus(f))))
/** p를 비우면 위의 자갈이 쏟아지고, 그 자갈이 막고 있던 용암까지 따라 내려오는가 */
export function spillsLava(bot: Bot, p: Vec3): boolean {
  for (let u = p.offset(0, 1, 0); falls(at(bot, u)?.name); u = u.offset(0, 1, 0)) if (touchesLava(bot, u)) return true
  return false
}
export const touchesLiquid = (bot: Bot, p: Vec3) => FACES.some((f) => f.y >= 0 && isLiquid(at(bot, p.plus(f))))

/** 발·머리 칸을 둘러싼 10칸 중 뚫려 있는 칸 */
export function openings(bot: Bot): Vec3[] {
  const f = feet(bot)
  const head = f.offset(0, 1, 0)
  return [f.offset(0, -1, 0), ...DIRS.map((d) => f.plus(d)), ...DIRS.map((d) => head.plus(d)), head.offset(0, 1, 0)]
    .filter((p) => !isSolid(at(bot, p)))
}
export const isEnclosed = (bot: Bot) => openings(bot).length === 0

const skyCache = new WeakMap<Bot, { at: number; pos: string; open: boolean }>()
/**
 * 머리 위치에서 통과 가능한 칸을 따라가며 가까운 곳에 하늘이 뚫려 있는지 본다.
 * 나무 그늘은 지상, 입구를 막은 굴은 지하로 정확히 구분된다.
 */
/** 그 칸 위로 하늘까지 막힌 것이 없는가 */
export const openAbove = (bot: Bot, p: Vec3) => { for (let h = 1; h <= 48; h++) { const b = at(bot, p.offset(0, h, 0)); if (!b) return true; if (b.boundingBox !== 'empty') return false } return true }
export function reachesSky(bot: Bot): boolean {
  if (!inOverworld(bot)) return false
  const start = feet(bot).offset(0, 1, 0)
  const cached = skyCache.get(bot)
  if (cached && cached.pos === start.toString() && Date.now() - cached.at < 500) return cached.open
  const open = floodToSky(bot, start)
  skyCache.set(bot, { at: Date.now(), pos: start.toString(), open })
  return open
}

function floodToSky(bot: Bot, start: Vec3): boolean {
  const passes = (p: Vec3) => { const b = at(bot, p); return !b || b.boundingBox === 'empty' || b.name.endsWith('_leaves') }
  const seen = new Set([start.toString()])
  const queue = [start]
  for (let i = 0; i < queue.length && i < 160; i++) {
    const p = queue[i]
    if (columnOpen(bot, p, passes)) return true
    for (const f of FACES) {
      const n = p.plus(f)
      if (Math.abs(n.x - start.x) + Math.abs(n.z - start.z) > 6 || Math.abs(n.y - start.y) > 6) continue
      if (!seen.has(n.toString()) && passes(n)) { seen.add(n.toString()); queue.push(n) }
    }
  }
  return false
}

function columnOpen(_bot: Bot, p: Vec3, passes: (p: Vec3) => boolean): boolean {
  for (let y = 1; y <= 48; y++) if (!passes(p.offset(0, y, 0))) return false
  return true
}

/** 피글린이 제 것으로 여기는 블록. 보루 벽에는 금 박힌 흑암이 섞여 있다 */
export const GUARDED = ['nether_gold_ore', 'gilded_blackstone', 'gold_block', 'chest', 'trapped_chest', 'ender_chest', 'barrel']
/** 캐면 열여섯 칸 안의 피글린이 벽 너머에서도, 금을 걸쳤어도 덤비는 블록인가. 지나가다 하나 캔 것으로 두 번 맞아 체력 13을 잃었다 */
export const provokes = (bot: Bot, p: Vec3) => GUARDED.includes(at(bot, p)?.name ?? '') && piglinWithin(bot, 18)
export const piglinWithin = (bot: Bot, range: number) => Object.values(bot.entities).some((e) => e.name === 'piglin' && e.isValid && e.position.distanceTo(bot.entity.position) < range)
/** 버전에 따라 'minecraft:the_nether'처럼 오기도 한다 */
export const dimensionOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '')
const inOverworld = (bot: Bot) => dimensionOf(bot) === 'overworld'

/** 해 질 무렵(몹 스폰 직전)부터 새벽까지. 침대는 12542틱부터 사용 가능. */
export const isNight = (bot: Bot) => inOverworld(bot) && bot.time.timeOfDay >= 12300 && bot.time.timeOfDay < 23400
export const canSleepNow = (bot: Bot) => inOverworld(bot) && bot.time.timeOfDay >= 12542 && bot.time.timeOfDay < 23400

/** 두 점 사이를 막는 단단한 블록이 없는가 */
export function clearLine(bot: Bot, from: Vec3, to: Vec3): boolean {
  const delta = to.minus(from)
  const dist = delta.norm()
  if (dist < 0.5) return true
  const step = delta.scaled(0.25 / dist)
  const p = from.clone()
  for (let d = 0; d < dist; d += 0.25) {
    if (isSolid(at(bot, p.floored()))) return false
    p.add(step)
  }
  return true
}

/** 모서리를 스치는 시선은 서버에서 막힐 수 있으므로 조금씩 비켜 봐도 뚫려 있어야 보이는 것으로 친다 */
export function sees(bot: Bot, eye: Vec3, point: Vec3): boolean {
  const way = point.minus(eye), n = Math.ceil(way.norm() / 0.05)
  return [[0, 0], [0.08, 0.08], [-0.08, 0.08], [0.08, -0.08], [-0.08, -0.08]].every(([x, z]) => {
    for (let i = 0; i <= n; i++) if (isSolid(at(bot, eye.plus(way.scaled(i / n)).offset(i === n ? 0 : x, 0, i === n ? 0 : z).floored()))) return false
    return true
  })
}

/** 마그마 블록은 몸이 닿는 칸이 아니라 딛고 선 칸이라 따로 본다. 0.5초마다 1씩 깎여 10초면 죽는다. 웅크리면 깎이지 않는다 */
export const onMagma = (bot: Bot) => bot.entity.onGround && at(bot, bot.entity.position.offset(0, -0.05, 0).floored())?.name === 'magma_block'

/** 밑이 비면 쏟아지는 블록 */
export const falls = (name = '') => /^(red_|suspicious_)?sand$|gravel|concrete_powder/.test(name)

/** p 칸이 비었을 때 거기로 발을 디디면 크게 다치는가. 석순 위로 떨어지면 여섯 칸에도 18을 잃는다 */
export function badDrop(bot: Bot, p: Vec3, limit = 3): boolean {
  for (let d = 0; d <= 16; d++) {
    const b = at(bot, p.offset(0, -d, 0))
    if (!b || isLava(b)) return true
    if (b.name === 'pointed_dripstone') return d > 1
    if (b.name === 'water') return false
    if (isSolid(b)) return d > limit
  }
  return true
}
