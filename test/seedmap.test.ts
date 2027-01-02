import assert from 'node:assert/strict'
import test from 'node:test'
import { GRIDS, netherSpots, spots } from '../src/tools/seedmap.ts'

const has = (list: { x: number; z: number }[], x: number, z: number) => list.some((p) => p.x === x && p.z === z)
test('시드로 셈한 구조물 자리가 1.16.1 서버의 locate와 같다', () => {
  assert.ok(has(spots(20007n, GRIDS.village), -288, -432))
  assert.ok(has(spots(20014n, GRIDS.shipwreck), -288, -176))
  assert.ok(has(spots(20008n, GRIDS.ruinedPortal), 368, 112))
  assert.ok(has(netherSpots(20017n).fortresses, 240, 160))
  assert.ok(has(netherSpots(20017n).bastions, -272, 576))
})
