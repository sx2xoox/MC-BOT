import fs from 'node:fs'
import path from 'node:path'

export interface Records { fullIronMs?: number; stage1ClearMs?: number; diamondToolsMs?: number; speedrunGearMs?: number; netherKitMs?: number; diamondPickaxeMs?: number; obsidianMs?: number; netherMs?: number; blazeRodsMs?: number; pearlsMs?: number; returnMs?: number; endMs?: number; dragonMs?: number; diamondSetMs?: number }

const pad = (n: number) => String(n).padStart(2, '0')
export const formatMs = (ms: number) => {
  const s = Math.floor(ms / 1000)
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

/** 콘솔 + JSONL 로그. 한 줄 = { ts, t(첫 스폰 이후 ms), type, ...data } */
export class RunLogger {
  readonly file: string
  private startedAt: number | null = null
  private readonly recordsFile: string

  constructor(dir: string, now = new Date()) {
    fs.mkdirSync(dir, { recursive: true })
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
    let file = path.join(dir, `run-${stamp}.jsonl`)
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `run-${stamp}-${i}.jsonl`)
    this.file = file
    this.recordsFile = path.join(dir, 'records.json')
  }

  /** 스피드런 타이머 시작(첫 스폰). 재접속해도 초기화하지 않는다. */
  startClock() { this.startedAt ??= Date.now() }
  get elapsed() { return this.startedAt === null ? 0 : Date.now() - this.startedAt }

  event(type: string, data: Record<string, unknown> = {}, message?: string) {
    fs.appendFileSync(this.file, JSON.stringify({ ts: new Date().toISOString(), t: this.elapsed, type, ...data }) + '\n')
    const detail = message ?? (Object.keys(data).length ? JSON.stringify(data) : '')
    console.log(`[${formatMs(this.elapsed)}] ${type.padEnd(12)} ${detail}`)
  }

  /** 기록을 최고 기록과 비교·갱신한다. 맨몸에서 시작한 실행(fromScratch)만 비교 대상이다. */
  record(key: keyof Records, label: string, fromScratch: boolean) {
    const ms = this.elapsed
    if (!fromScratch) {
      this.event('milestone', { key, elapsedMs: ms, fromScratch }, `${label} ${formatMs(ms)} (이어하기라 기록 비교 제외)`)
      return
    }
    let records: Records = {}
    try { records = JSON.parse(fs.readFileSync(this.recordsFile, 'utf8')) } catch { /* 첫 기록 */ }
    const best = records[key]
    const isBest = best === undefined || ms < best
    if (isBest) fs.writeFileSync(this.recordsFile, JSON.stringify({ ...records, [key]: ms }, null, 2) + '\n')
    const diff = best === undefined ? '첫 기록' : isBest ? `신기록! 이전 ${formatMs(best)}` : `최고 ${formatMs(best)}`
    this.event('milestone', { key, elapsedMs: ms, fromScratch, previousBestMs: best ?? null, isBest }, `${label} ${formatMs(ms)} (${diff})`)
  }
}
