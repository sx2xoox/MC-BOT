import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { findRoute, stepCost, type Cell } from '../src/skills/route.ts'

const walk = async (cell: (p: Vec3) => Cell, goal: Vec3) => findRoute(cell, new Vec3(0, 50, 0), goal)

test('바위 속은 곧게 간다', async () => {
  const steps = await walk(() => 'soft', new Vec3(10, 50, 0))
  assert.equal(steps?.length, 10)
})
test('용암 벽은 맞닿지도 않고 돌아간다', async () => {
  const lava = (p: Vec3) => p.x === 5 && Math.abs(p.z) <= 3 && Math.abs(p.y - 50) <= 20
  const steps = await walk((p) => (lava(p) ? 'lava' : 'soft'), new Vec3(10, 50, 0))
  assert.ok(steps)
  for (const { to } of steps) for (const c of [to, to.offset(0, 1, 0)]) {
    for (const d of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) assert.ok(!lava(c.plus(d)))
  }
})
test('허공을 건너느니 옆 바위로 돌아간다', async () => {
  const gap = (p: Vec3) => p.x >= 3 && p.x <= 9 && p.z < 4 && p.z > -20
  const steps = await walk((p) => (gap(p) ? 'open' : 'soft'), new Vec3(12, 50, 0))
  assert.ok(steps?.every(({ to }) => !gap(to)))
})
test('기반암에 갇힌 목표는 길이 없다', async () => {
  const goal = new Vec3(4, 50, 0)
  const near = (p: Vec3) => p.distanceTo(goal) < 4 && p.distanceTo(goal) > 2
  assert.equal(await findRoute((p) => (near(p) ? 'hard' : 'soft'), new Vec3(-3, 50, 0), goal, { maxNodes: 3000 }), null)
})
test('울타리는 디디지 않는다', async () => {
  const fence = (p: Vec3) => p.y === 49 && p.x >= 2 && p.x <= 6 && Math.abs(p.z) <= 2
  const steps = await walk((p) => (fence(p) ? 'fence' : p.y >= 50 ? 'open' : 'soft'), new Vec3(9, 50, 0))
  assert.ok(steps?.every(({ to }) => !fence(to.offset(0, -1, 0))))
})

test('자갈이 막고 있는 용암 밑으로는 길을 내지 않는다', () => {
  const at = (top: Cell) => (p: Vec3): Cell => (p.x === 1 && p.z === 0 && p.y === 52 ? 'loose' : p.x === 1 && p.z === 0 && p.y === 53 ? top : 'soft')
  assert.equal(stepCost(at('lava'), new Vec3(0, 50, 0), new Vec3(1, 0, 0), 0), Infinity)
  assert.ok(stepCost(at('soft'), new Vec3(0, 50, 0), new Vec3(1, 0, 0), 0) < Infinity)
})
