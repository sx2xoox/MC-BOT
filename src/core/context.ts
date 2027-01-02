import type { Bot } from 'mineflayer'
import type { Movements } from 'mineflayer-pathfinder'
import type { Vec3 } from 'vec3'
import type { Config } from '../config.ts'
import type { Records, RunLogger } from '../ops/logger.ts'
import type { PlanMemory, Stage } from './planner.ts'

/** 상위 인터럽트·일시정지·사망 등으로 현재 태스크가 중단됨. 스킬은 이 오류를 삼키면 안 된다. */
export class TaskAborted extends Error {
  constructor(readonly reason: string) { super(`중단: ${reason}`) }
}
/** 스킬이 목적을 달성하지 못함. 목표 쪽에서 다른 방법으로 우회할 수 있다. */
export class SkillFailed extends Error {
  constructor(message: string) {
    super(message)
    if (process.env.DEBUG_BOT) console.debug(`  · ${message}`)
  }
}

/** 가까이 붙은 것은 한 곳으로 치고 최근 16곳만 기억한다 */
const noted = (places: Vec3[], pos: Vec3) => (places.some((w) => w.distanceTo(pos) < 24) ? places : [...places.slice(-15), pos.clone()])

export interface Station { pos: Vec3; kind: string; tries: number }

/** 재접속해도 유지되는 기억. 진행도는 저장하지 않는다(항상 인벤토리에서 재계산). */
export class Memory implements PlanMemory {
  foodSecured = false
  provisioned = false
  nightsSurvived = 0
  /** 설치 후 아직 회수하지 못한 작업대·화로 */
  stations: Station[] = []
  /** 실패한 채집 대상. key → 만료 시각 */
  blacklist = new Map<string, number>()
  /** 몹에게 밀렸던 장소. 한동안 근처 광석을 노리지 않는다. */
  dangerZones: { pos: Vec3; until: number }[] = []
  deferred = new Map<Stage, number>()
  /** 지나가며 본 물. 양동이를 채울 때 처음부터 다시 찾지 않는다 */
  waters: Vec3[] = []
  /** 지나가며 본 넓은 용암 호수. 흑요석을 만들 곳 */
  lavas: Vec3[] = []
  /** 탐색하며 들른 자리. 같은 섬을 맴돌지 않게 한다 */
  explored: Vec3[] = []
  exploreHeading = Math.random() * Math.PI * 2
  mineHeading = Math.floor(Math.random() * 4)
  /** 이번 실행에서 이미 달성한 구간 기록 */
  milestones = new Set<keyof Records>()
  /** 이번 실행이 맨몸에서 시작했는가. 첫 접속 때 한 번만 정한다. */
  fromScratch: boolean | null = null

  /** 짓는 중이거나 완성한 네더 포탈. origin은 틀의 왼쪽 아래 칸, dir은 틀이 뻗는 방향 */
  portal: { origin: Vec3; dir: Vec3 } | null = null
  /** 네더에서 요새를 찾아가는 방향. 싸우거나 숨느라 mineHeading이 바뀌어도 그대로 둔다 */
  course: number | null = null
  /** 블레이즈를 가둔 스포너 방 */
  den: { cell: Vec3; spawner: Vec3 } | null = null
  /** 금 블록을 캐는 막힌 방 */
  vault: Vec3 | null = null
  /** 지나가며 본 뒤틀린 숲 */
  forests: Vec3[] = []
  /** 엔더맨을 불러들이는 자리 */
  hide: Vec3 | null = null
  /** 그 자리에서 진주를 못 얻고 지나간 횟수(1분 단위) */
  dryLures = 0
  /** 엔더맨이 보이지 않아 떠난 자리 */
  usedHides: Vec3[] = []
  obsidianPlaced = 0
  /** 파고 있는 포탈 거푸집 */
  castSite: { origin: Vec3; dir: Vec3 } | null = null
  /** 엔더의 눈으로 알아낸 요새 시작 지점 */
  stronghold: Vec3 | null = null
  dragonDead = false
  /** 일부러 잠수하는 동안. 이때까지는 숨과 밤을 잠수가 알아서 챙긴다 */
  divingUntil = 0
  /** 바다 밑 땅속으로 들어와 있는가. 다시 하늘이 보이면 풀린다 */
  sunk = false
  salvage = false
  /** 네더에 들어와 처음 선 자리. 흑요석이 없으면 이리로 되돌아와 나간다 */
  entry: Vec3 | null = null
  diamondsSince?: number
  looted = false
  villageSince?: number
  chests = 0
  /** 활 재료를 구하기 시작한 때 */
  bowSince?: number
  bedsSince?: number
  bedsReady = false
  salvageFrom?: Vec3
  salvageTries = 0
  /** 눈을 던지거나 틀에 끼우기 시작했다. 그때부터는 진주가 줄어도 진주 단계로 돌아가지 않는다 */
  eyesUsed = false
  /** 용암 위에 부어 둔 물. 흑요석을 캐는 동안에는 도로 떠 오지 않는다 */
  waterPoured = false
  /** 물을 부은 뒤 서 있던 마른 자리 */
  floodStand: Vec3 | null = null
  /** 용암에 부은 물의 원천이 있는 칸 */
  floodPour: Vec3 | null = null

  /** 좌표에 묶인 기억은 다른 차원에서 의미가 없다 */
  onDimensionChange() {
    this.castSite = null
    if (this.portal) { this.portal = null; this.obsidianPlaced = 0 }
    this.den = null
    this.course = null
    this.forests = []
    this.hide = null
    this.usedHides = []
    this.stations = []
    this.dangerZones = []
    this.waters = []
    this.lavas = []
    this.explored = []
    this.blacklist.clear()
    this.waterPoured = false
    this.salvage = false
  }
  onDeath() {
    this.stronghold = null
    this.eyesUsed = false
    this.den = null
    this.foodSecured = false
    this.provisioned = false
    this.nightsSurvived = 0
    this.waterPoured = false
    this.stations = []
    this.deferred.clear()
  }
  ban(pos: Vec3 | string, ms = 180_000) { this.blacklist.set(pos.toString(), Date.now() + ms) }
  noteWater(pos: Vec3) { this.waters = noted(this.waters, pos) }
  noteForest(pos: Vec3) { this.forests = noted(this.forests, pos) }
  noteLava(pos: Vec3) { this.lavas = noted(this.lavas, pos) }
  /** from에서 가로로 가장 가까운, 아직 가 볼 만한 물 */
  knownWater(from: Vec3) { return this.nearestKnown(this.waters, from) }
  knownLava(from: Vec3) { return this.nearestKnown(this.lavas, from) }
  private nearestKnown(places: Vec3[], from: Vec3): Vec3 | null {
    const flat = (w: Vec3) => Math.hypot(w.x - from.x, w.z - from.z)
    return places.filter((w) => !this.banned(w)).sort((a, b) => flat(a) - flat(b))[0] ?? null
  }
  banned(pos: Vec3 | string) { return (this.blacklist.get(pos.toString()) ?? 0) > Date.now() }
  markDanger(pos: Vec3) {
    this.dangerZones = [...this.dangerZones.filter((z) => z.until > Date.now()), { pos: pos.clone(), until: Date.now() + 5 * 60_000 }]
  }
  dangerous(pos: Vec3, radius = 16) { return this.dangerZones.some((z) => z.until > Date.now() && z.pos.distanceTo(pos) < radius) }
  deferredStages(): Set<Stage> {
    const now = Date.now()
    return new Set([...this.deferred].filter(([, until]) => until > now).map(([s]) => s))
  }
}

export interface Stats { deaths: number; kills: Record<string, number>; mined: Record<string, number>; crafted: Record<string, number> }
export const newStats = (): Stats => ({ deaths: 0, kills: {}, mined: {}, crafted: {} })
export const bump = (r: Record<string, number>, k: string, n = 1) => { r[k] = (r[k] ?? 0) + n }

/** 모든 스킬이 공유하는 실행 컨텍스트. 한 번에 태스크 하나만 돌기 때문에 signal도 하나다. */
export class Ctx {
  signal: AbortSignal = new AbortController().signal
  lastProgress = Date.now()
  readonly moves: { travel: Movements; combat: Movements; town: Movements }

  constructor(
    readonly bot: Bot, readonly config: Config, readonly log: RunLogger,
    readonly memory: Memory, readonly stats: Stats, moves: { travel: Movements; combat: Movements; town: Movements },
  ) { this.moves = moves }

  /** 제자리 작업(제련 대기 등)이 정상 진행 중임을 스턱 감지기에 알린다. */
  progress() { this.lastProgress = Date.now() }

  check() { if (this.signal.aborted) throw this.signal.reason }

  /** 이동·채굴을 즉시 멈춘다. */
  halt() {
    this.bot.pathfinder.setGoal(null)
    this.bot.stopDigging()
    this.bot.clearControlStates()
  }

  /** 디버그용: 마지막으로 기다리기 시작한 자리. 한곳에 오래 멈췄을 때 어느 함수인지 남긴다 */
  waitingAt = ''
  private trace() { if (process.env.DEBUG_BOT) this.waitingAt = new Error().stack ?? '' }

  async sleep(ms: number) {
    this.trace()
    const end = Date.now() + ms
    while (true) {
      this.check()
      const left = end - Date.now()
      if (left <= 0) return
      await new Promise((r) => setTimeout(r, Math.min(left, 50)))
    }
  }

  /**
   * mineflayer 비동기 호출은 모두 이걸로 감싼다. 중단/시간초과 시 봇을 멈추고
   * 원래 작업이 정리될 때까지 잠깐 기다려, 유령 작업이 다음 태스크와 겹치지 않게 한다.
   */
  async guard<T>(op: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    this.trace()
    let timer: NodeJS.Timeout | undefined
    let onAbort: (() => void) | undefined
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SkillFailed(`${label}: 시간 초과`)), timeoutMs)
      onAbort = () => reject(this.signal.reason)
      if (this.signal.aborted) onAbort()
      else this.signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([op, interrupted])
    } catch (err) {
      if (err instanceof TaskAborted || err instanceof SkillFailed) {
        this.halt()
        await Promise.race([op.catch(() => {}), new Promise((r) => setTimeout(r, 1000))])
        throw err
      }
      throw new SkillFailed(`${label}: ${err instanceof Error ? err.message : err}`)
    } finally {
      clearTimeout(timer)
      if (onAbort) this.signal.removeEventListener('abort', onAbort)
    }
  }
}

/** 스킬 실패는 false로 바꾸고, 중단 신호는 그대로 전파한다. */
export async function attempt(op: Promise<unknown>): Promise<boolean> {
  try { await op; return true } catch (err) {
    if (!(err instanceof SkillFailed)) throw err
    // 즉시 실패하는 시도가 반복문에서 되풀이돼도 이벤트 루프(연결 유지 등)를 막지 않게 한다
    await new Promise((r) => setImmediate(r))
    return false
  }
}
