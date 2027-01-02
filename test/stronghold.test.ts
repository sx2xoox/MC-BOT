import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crossing, exitPoint, locate, type Ray } from '../src/core/stronghold.ts'

/** 서버가 좌표를 1/4096칸으로 깎아 보내는 것까지 흉내 낸다 */
const throwEye = (x: number, z: number, tx: number, tz: number): Ray => {
  const d = Math.hypot(tx - x, tz - z), q = (v: number) => Math.round(v * 4096) / 4096
  return { x, z, dx: q(((tx - x) / d) * 12), dz: q(((tz - z) / d) * 12) }
}

test('열다섯 칸 떨어져 두 번 던져도 요새 청크를 정확히 집는다', () => {
  let wrong = 0
  for (let i = 0; i < 300; i++) {
    const turn = i * 2.399, far = 150 + (i * 37) % 1500
    const x = 1700.3 + (i % 7), z = -350.7 + (i % 5)
    const tx = Math.round((x + Math.cos(turn) * far) / 16) * 16, tz = Math.round((z + Math.sin(turn) * far) / 16) * 16
    const a = throwEye(x, z, tx, tz), side = Math.hypot(a.dx, a.dz)
    const hit = locate(a, throwEye(x - (a.dz / side) * 15, z + (a.dx / side) * 15, tx, tz))
    if (hit?.x !== tx || hit?.z !== tz) wrong++
  }
  assert.ok(wrong <= 3, `${wrong}/300 틀림`)
})

test('1.21.4 서버에서 실제로 잰 두 방향이 /locate의 답과 같다', () => {
  const ray = (x: number, z: number, x2: number, z2: number): Ray => ({ x, z, dx: x2 - x, dz: z2 - z })
  const a = ray(-348.50456041941953, 1595.5, -343.47404284129453, 1603.518310546875)
  const b = ray(-361.5, 1603.5018374584283, -356.323974609375, 1611.4268862865533)
  assert.deepEqual(locate(a, b), { x: 96, z: 2304 })
})

test('나란하거나 뒤에서 만나는 방향은 버린다', () => {
  assert.equal(crossing({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 0, z: 5, dx: 1, dz: 0 }), null)
  assert.equal(crossing({ x: 0, z: 0, dx: 1, dz: 1 }, { x: 0, z: 10, dx: 1, dz: 2 }), null)
})

test('네더에서 나갈 자리는 첫 고리 밑이고, 이미 그 안이면 그대로다', () => {
  const p = exitPoint(30, 40)
  assert.ok(Math.abs(Math.hypot(p.x, p.z) - 230) < 1e-6 && p.x > 0 && p.z > p.x)
  const q = exitPoint(200, 100)
  assert.ok(Math.abs(q.x - 200) < 1e-6 && Math.abs(q.z - 100) < 1e-6)
})

test('네더 멀리에서는 첫 고리로 돌아가지 않고 가까운 바깥 고리에서 나간다', () => {
  const far = exitPoint(0, 1800)
  assert.ok(Math.abs(far.z - 1800) < 1e-6)
  const between = Math.hypot(exitPoint(600, 600).x, exitPoint(600, 600).z)
  assert.ok(between > 900 && between < 1100, String(between))
  assert.ok(Math.hypot(exitPoint(0, 330).x, exitPoint(0, 330).z) < 320)
})
