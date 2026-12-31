import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { createLoopDetector } from '../src/core/goalRunner.ts'

const fake = () => {
  const state = { t: 0, count: 10, pos: new Vec3(0, 40, 0) }
  const bot = { inventory: { items: () => [{ count: state.count }] }, entity: { get position() { return state.pos } } }
  const loop = createLoopDetector(() => state.t)
  /** n번 다시 시작하는 동안 한 번이라도 되풀이로 판정했는가 */
  const run = (n: number, step: (i: number) => void) => {
    let hit = false
    for (let i = 0; i < n; i++) { step(i); hit = loop.stuck({ bot } as never) || hit }
    return hit
  }
  return { state, run }
}

test('좁은 곳을 오가며 재시작만 하면 되풀이로 본다', () => {
  const { state, run } = fake()
  assert.equal(run(12, (i) => { state.t += 1000; state.pos = new Vec3(i % 3, 40, 0) }), true)
})
test('소지품이 늘거나 멀리 가고 있으면 되풀이가 아니다', () => {
  const a = fake()
  assert.equal(a.run(40, () => { a.state.t += 1000; a.state.count++ }), false)
  const b = fake()
  assert.equal(b.run(40, (i) => { b.state.t += 1000; b.state.pos = new Vec3(i, 40, 0) }), false)
})
test('드문드문 다시 시작하는 것은 되풀이가 아니다', () => {
  const { state, run } = fake()
  assert.equal(run(40, () => { state.t += 5000 }), false)
})
