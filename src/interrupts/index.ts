import type { Interrupt } from '../core/engine.ts'
import { adrift, drowning, embedded, fire, lava } from './hazards.ts'
import { blast, hunger, recover, smoke, spear, threat, volley, warden } from './vitals.ts'
import { night } from './night.ts'
import { stuck } from './stuck.ts'

/** 우선순위: 환경 위험 > 적 > 회복 > 물에서 나가기 > 배고픔 > 밤 > 끼임 */
export const createInterrupts = (): Interrupt[] => [lava, fire, warden, blast, drowning, embedded, smoke, spear, volley, threat, recover, adrift(), hunger, night, stuck()]
