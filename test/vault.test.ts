import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { caught, vaultCell } from '../src/goals/vault.ts'

const v = (x: number, y: number, z: number) => new Vec3(x, y, z)
const golds = [v(97, 36, 18), v(97, 36, 19), v(97, 36, 20), v(98, 36, 20), v(99, 36, 20), v(98, 37, 20), v(98, 38, 20)]

test('금 블록을 가장 많이 거둘 자리에 선다', () => {
  const cell = vaultCell(golds, () => true, v(50, 40, 20))!
  assert.equal(caught(cell, golds).length, 6)
  assert.ok(!golds.some((g) => g.equals(cell) || g.equals(cell.offset(0, 1, 0))))
})
test('몇 개 없거나 설 수 없으면 가지 않는다', () => {
  assert.equal(vaultCell(golds.slice(0, 2), () => true, v(50, 40, 20)), undefined)
  assert.equal(vaultCell(golds, () => false, v(50, 40, 20)), undefined)
})
