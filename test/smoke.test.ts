import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { liftOver } from '../src/skills/smoke.ts'

const cloud = (y: number) => ({ position: new Vec3(0, y, 0) })

test('연기 위로 올라설 높이를 셈한다', () => {
  assert.equal(liftOver([], 63), 0)
  assert.equal(liftOver([cloud(63)], 63), 1)
  assert.equal(liftOver([cloud(66)], 63), 0) // 머리 위의 연기는 닿지 않는다
  assert.equal(liftOver([cloud(63), cloud(65)], 63), 3) // 한 칸만 오르면 위의 연기에 머리가 닿는다
  assert.equal(liftOver([cloud(63), cloud(65), cloud(67)], 63), undefined) // 오를 데가 없으면 뛰어나간다
})
