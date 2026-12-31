import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { Memory } from '../src/core/context.ts'

test('본 물 가운데 가로로 가장 가까운 곳을 떠올리고, 가 본 곳은 뺀다', () => {
  const m = new Memory()
  m.noteWater(new Vec3(100, 62, 0))
  m.noteWater(new Vec3(105, 62, 0)) // 같은 물가로 본다
  m.noteWater(new Vec3(0, 62, 60))
  assert.equal(m.waters.length, 2)
  const near = m.knownWater(new Vec3(0, -50, 0))!
  assert.equal(near.z, 60)
  m.ban(near)
  assert.equal(m.knownWater(new Vec3(0, -50, 0))!.x, 100)
  m.onDimensionChange()
  assert.equal(m.knownWater(new Vec3(0, 0, 0)), null)
})
