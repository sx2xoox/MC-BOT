import { Ctx, SkillFailed, TaskAborted } from './context.ts'

export interface Interrupt {
  name: string
  /** 클수록 우선. 실행 중인 태스크보다 높을 때만 선점한다. */
  priority: number
  /** 100ms마다 호출되므로 가볍고 부작용이 없어야 한다. */
  should(ctx: Ctx): boolean
  run(ctx: Ctx): Promise<void>
}

export interface Task { name: string; run(ctx: Ctx): Promise<void> }

export interface EngineHooks {
  /** 인터럽트가 없을 때 할 일. 일시정지 중이면 호출되지 않는다. */
  nextTask(ctx: Ctx): Task | null
  onFailure(ctx: Ctx, task: Task, err: SkillFailed): Promise<void>
  /** 주변 지형을 아직 모르는 동안(접속·부활 직후) false. 그동안은 아무것도 하지 않는다. */
  ready?(ctx: Ctx): boolean
}

const GOAL_PRIORITY = 0

/**
 * 단일 실행 루프. 태스크는 항상 하나만 돌고, 감시 타이머가 더 높은 우선순위의
 * 인터럽트를 발견하면 AbortSignal로 현재 태스크를 중단시킨다. 인터럽트가 끝나면
 * 이전 태스크를 "재개"하는 대신 인벤토리를 다시 보고 다음 할 일을 새로 고른다.
 */
export class Engine {
  paused = false
  /** 채팅 명령 등 외부에서 넣은 1회성 태스크. 끝날 때까지 남아 있다. */
  private requested: Task | null = null
  private current: { name: string; priority: number; abort: AbortController } | null = null
  private stopped = false
  private readonly interrupts: Interrupt[]

  constructor(private readonly ctx: Ctx, interrupts: Interrupt[], private readonly hooks: EngineHooks) {
    this.interrupts = [...interrupts].sort((a, b) => b.priority - a.priority)
  }

  get currentName() { return this.current?.name ?? (this.paused ? '일시정지' : '대기') }
  get runningGoal() { return this.current?.priority === GOAL_PRIORITY }

  abort(reason: string) { this.current?.abort.abort(new TaskAborted(reason)) }
  request(task: Task) {
    this.requested = task
    if (this.runningGoal) this.abort(task.name)
  }
  pause() { this.paused = true; this.requested = null; if (this.runningGoal) this.abort('일시정지') }
  resume() { this.paused = false }
  stop(reason: string) { this.stopped = true; this.abort(reason) }

  private pick(above: number): Interrupt | undefined {
    if (!this.alive()) return undefined
    return this.interrupts.find((i) => i.priority > above && i.should(this.ctx))
  }
  private alive() { return !!this.ctx.bot.entity && this.ctx.bot.health > 0 && (this.hooks.ready?.(this.ctx) ?? true) }

  async run() {
    const watcher = setInterval(() => {
      if (!this.current || this.current.abort.signal.aborted) return
      const hit = this.pick(this.current.priority)
      if (hit) this.abort(hit.name)
    }, 100)
    try {
      while (!this.stopped) {
        if (!this.alive()) { await delay(200); continue }
        const interrupt = this.pick(GOAL_PRIORITY)
        if (interrupt) { await this.exec(interrupt, interrupt.priority); continue }
        const request = this.requested
        const task = request ?? (this.paused ? null : this.hooks.nextTask(this.ctx))
        if (task) {
          const finished = await this.exec(task, GOAL_PRIORITY)
          // 인터럽트에 끊긴 명령은 남겨 두었다가 위험이 지나면 다시 한다
          if (finished && this.requested === request) this.requested = null
        }
        else { this.ctx.progress(); await delay(200) } // 할 일이 없어 서 있는 것은 끼임이 아니다
      }
    } finally { clearInterval(watcher) }
  }

  /** 끝까지(성공이든 실패든) 갔으면 true, 도중에 선점당했으면 false */
  private async exec(task: Task, priority: number): Promise<boolean> {
    let finished = true
    const abort = new AbortController()
    this.current = { name: task.name, priority, abort }
    this.ctx.signal = abort.signal
    this.ctx.progress()
    if (priority > GOAL_PRIORITY) this.ctx.log.event('interrupt', { name: task.name })
    try {
      await task.run(this.ctx)
    } catch (err) {
      if (err instanceof TaskAborted) finished = false // 정상적인 선점
      else {
        // 예상 못 한 오류도 봇을 죽이지 않고 실패로 취급해 다시 계획한다
        const failure = err instanceof SkillFailed ? err : new SkillFailed(err instanceof Error ? err.message : String(err))
        this.ctx.log.event('fail', { task: task.name, error: failure.message, ...(err === failure ? {} : { stack: (err as Error)?.stack }) }, `${task.name}: ${failure.message}`)
        if (priority === GOAL_PRIORITY && !this.stopped) {
          await this.hooks.onFailure(this.ctx, task, failure).catch(() => {})
        }
      }
    } finally {
      this.current = null
      try { this.ctx.halt() } catch { /* 연결이 끊긴 뒤 */ }
    }
    await delay(50) // 즉시 끝나는 태스크가 CPU를 독점하지 않도록
    return finished
  }
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
