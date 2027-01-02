import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { bridgeTo } from '../src/skills/landing.ts'

const wall = (p: Vec3) => p.x < 0
const free = (p: Vec3) => p.x >= 0
test('떨어질 때 벽에서 발밑까지 블록을 이어 놓는다', () => {
  assert.deepEqual(bridgeTo(wall, free, new Vec3(0, 50, 0))!.map((s) => s.cell.x), [0])
  const far = bridgeTo(wall, free, new Vec3(2, 50, 0))!
  assert.deepEqual(far.map((s) => s.cell.x), [0, 1, 2]) // 벽에 붙은 칸부터 놓아야 다음 칸이 붙는다
  assert.deepEqual(far.map((s) => s.on.x), [-1, 0, 1])
  assert.equal(bridgeTo(wall, free, new Vec3(3, 50, 0)), undefined) // 닿기에는 너무 멀다
})
