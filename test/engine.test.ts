import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attempt, Ctx, SkillFailed, TaskAborted } from '../src/core/context.ts'
import { Engine, type Interrupt, type Task } from '../src/core/engine.ts'

function setup(interrupts: Interrupt[], nextTask: () => Task | null) {
  const bot = {
    entity: {}, health: 20, clearControlStates() {}, stopDigging() {}, pathfinder: { setGoal() {} },
  }
  const log = { event() {} }
  const ctx = new Ctx(bot as never, {} as never, log as never, {} as never, {} as never, {} as never)
  const failures: string[] = []
  const engine = new Engine(ctx, interrupts, { nextTask, onFailure: async (_c, _t, e) => { failures.push(e.message) } })
  return { ctx, bot, engine, failures }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('인터럽트가 목표를 선점하고, 끝나면 목표를 다시 고른다', async () => {
  const order: string[] = []
  let danger = false
  let planned = 0
  const { engine } = setup(
    [{ name: '위험', priority: 80, should: () => danger, run: async () => { order.push('위험'); danger = false } }],
    () => { planned++; return { name: 'g', run: async (c) => { order.push(`목표${planned}`); await c.sleep(5000) } } },
  )
  const done = engine.run()
  await wait(100); danger = true
  await wait(400); engine.stop('끝'); await done
  assert.deepEqual(order, ['목표1', '위험', '목표2'])
})

test('높은 우선순위만 낮은 인터럽트를 선점한다', async () => {
  const order: string[] = []
  let low = true
  let high = false
  const { engine } = setup([
    { name: 'low', priority: 10, should: () => low, run: async (c) => { order.push('low'); try { await c.sleep(300) } finally { low = false } } },
    { name: 'high', priority: 90, should: () => high, run: async () => { order.push('high'); high = false } },
  ], () => null)
  const done = engine.run()
  await wait(80); high = true
  await wait(400); engine.stop('끝'); await done
  assert.deepEqual(order, ['low', 'high'])
})

test('일시정지 중에도 생존 인터럽트는 동작한다', async () => {
  let danger = false
  let goals = 0
  let saved = 0
  const { engine } = setup(
    [{ name: '위험', priority: 80, should: () => danger, run: async () => { saved++; danger = false } }],
    () => ({ name: 'g', run: async () => { goals++ } }),
  )
  engine.pause()
  const done = engine.run()
  danger = true
  await wait(350)
  assert.equal(saved, 1); assert.equal(goals, 0)
  engine.resume(); await wait(300)
  engine.stop('끝'); await done
  assert.ok(goals > 0)
})

test('예상 못 한 오류에도 루프가 죽지 않고 실패로 처리된다', async () => {
  let runs = 0
  const { engine, failures } = setup([], () => ({ name: 'g', run: async () => { runs++; if (runs === 1) throw new TypeError('버그') } }))
  const done = engine.run()
  await wait(250); engine.stop('끝'); await done
  assert.deepEqual(failures, ['버그'])
  assert.ok(runs > 1)
})

test('attempt는 스킬 실패만 삼키고 중단은 전파한다', async () => {
  assert.equal(await attempt(Promise.reject(new SkillFailed('x'))), false)
  await assert.rejects(attempt(Promise.reject(new TaskAborted('y'))), TaskAborted)
})

test('guard는 시간 초과·중단 시 봇을 멈춘다', async () => {
  const { ctx, bot } = setup([], () => null)
  let halted = 0
  bot.stopDigging = () => { halted++ }
  await assert.rejects(ctx.guard(new Promise(() => {}), 30, '테스트'), /시간 초과/)
  const ac = new AbortController()
  ctx.signal = ac.signal
  setTimeout(() => ac.abort(new TaskAborted('인터럽트')), 20)
  await assert.rejects(ctx.guard(new Promise(() => {}), 5000, '테스트'), TaskAborted)
  assert.equal(halted, 2)
})

test('할 일이 없어 서 있는 동안은 진척이 없는 것으로 치지 않는다', async () => {
  const { ctx, engine } = setup([], () => null)
  const done = engine.run()
  await wait(700)
  assert.ok(Date.now() - ctx.lastProgress < 400)
  engine.stop('끝'); await done
})

test('인터럽트에 끊긴 명령은 위험이 지나면 다시 하고, 끝나면 한 번으로 끝난다', async () => {
  let danger = false
  let started = 0
  let arrived = 0
  const { engine } = setup(
    [{ name: '위험', priority: 80, should: () => danger, run: async () => { danger = false } }], () => null)
  const done = engine.run()
  engine.request({ name: '!come', run: async (c) => { started++; await c.sleep(300); arrived++ } })
  await wait(400); // 200ms 대기 후 시작하므로 아직 진행 중
  danger = true
  await wait(1200)
  engine.stop('끝'); await done
  assert.equal(started, 2); assert.equal(arrived, 1)
})
