import type { Interrupt } from '../core/engine.ts'
import { fire, drowning, embedded, lava } from './hazards.ts'
import { hunger, recover, threat } from './vitals.ts'
import { night } from './night.ts'
import { stuck } from './stuck.ts'

/** 우선순위: 환경 위험 > 적 > 회복 > 배고픔 > 밤 > 끼임 */
export const createInterrupts = (): Interrupt[] => [lava, fire, drowning, embedded, threat, recover, hunger, night, stuck()]
