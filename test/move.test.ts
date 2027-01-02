import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { cliffAhead, cornerSafeAim, safeToBuild } from '../src/skills/move.ts'

/** y<64는 땅, 그 위는 허공. solid로 추가 블록을 놓는다 */
const world = (solid: (p: Vec3) => boolean = () => false) => (p: Vec3) => {
  const hard = p.y < 64 || solid(p)
  return { name: hard ? 'stone' : 'air', boundingBox: hard ? 'block' : 'empty' } as never
}
const up = (y: number) => [new Vec3(0, y, 0), new Vec3(0, y + 1, 0)] as const

test('탑은 떨어져도 되는 높이까지만 쌓는다', () => {
  assert.equal(safeToBuild(world(), ...up(64)), true)
  assert.equal(safeToBuild(world(), ...up(67)), true)
  assert.equal(safeToBuild(world(), ...up(70)), false)
  // 이미 쌓은 탑 위에서 다시 계산해도 마찬가지다
  assert.equal(safeToBuild(world((p) => p.x === 0 && p.z === 0 && p.y < 70), ...up(70)), false)
})
test('벽으로 둘러싸인 구덩이에서는 계속 쌓아 나온다', () => {
  assert.equal(safeToBuild(world((p) => p.y < 90 && (p.x !== 0 || p.z !== 0)), ...up(80)), true)
})
test('깊은 낭떠러지 위로는 다리를 놓지 않는다', () => {
  assert.equal(safeToBuild(world(), new Vec3(0, 80, 0), new Vec3(1, 80, 0)), false)
  assert.equal(safeToBuild(world(), new Vec3(0, 66, 0), new Vec3(1, 66, 0)), true)
})

test('칸 가장자리에 있으면 꺾기 전에 가운데로 먼저 붙는다', () => {
  const aim = cornerSafeAim(new Vec3(29.0, 12.2, 16.67), new Vec3(29, 12, 17))
  assert.deepEqual([aim.x, aim.z], [29.5, 16.67])
  const straight = cornerSafeAim(new Vec3(29.45, 12.2, 16.67), new Vec3(29, 12, 17))
  assert.deepEqual([straight.x, straight.z], [29.5, 17.5])
})
test('용암 위로는 다리를 놓지 않는다', () => {
  const pool = (p: Vec3) => (p.y === 63 && p.x > 0 ? { name: 'lava', boundingBox: 'empty' } as never : world()(p))
  assert.equal(safeToBuild(pool, new Vec3(0, 64, 0), new Vec3(1, 64, 0)), false)
})
test('낭떠러지로는 곧장 걸어가지 않는다', () => {
  const edge = (drop: number) => (p: Vec3) => { const hard = p.y < (p.x < 1 ? 64 : 64 - drop); return { name: hard ? 'stone' : 'air', boundingBox: hard ? 'block' : 'empty' } as never }
  const from = new Vec3(0.6, 64, 0.5), to = new Vec3(1.8, 64, 0.5)
  assert.equal(cliffAhead(edge(30), from, to), true)
  assert.equal(cliffAhead(edge(2), from, to), false)
  assert.equal(cliffAhead(edge(30), from, new Vec3(0.2, 64, 0.5)), false)
})
