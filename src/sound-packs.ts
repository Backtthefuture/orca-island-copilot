// CESP (openpeon.json) voice pack catalog and anti-spam cooldown throttle.

import type { SoundCategory, VoicePackId } from './protocol'

export interface SoundCueMeta {
  category: SoundCategory
  file: string
  title: string
  line: string
}

export interface VoicePackMeta {
  id: VoicePackId
  icon: string
  displayName: string
  shortName: string
  description: string
  cues: Record<SoundCategory, SoundCueMeta>
}

export const VOICE_PACKS: Record<VoicePackId, VoicePackMeta> = {
  sanguo: {
    id: 'sanguo',
    icon: '🪭',
    displayName: '《三国志》军师包',
    shortName: '三国军师',
    description: '中文军师人声配古琴泛音、战鼓与青铜编钟（默认）。',
    cues: {
      'task.working': {
        category: 'task.working',
        file: 'task_working.m4a',
        title: '开工',
        line: '主公有令，即刻破阵！'
      },
      'input.required': {
        category: 'input.required',
        file: 'input_required.m4a',
        title: '等你拍板',
        line: '启禀主公，此事还请定夺！'
      },
      'task.complete': {
        category: 'task.complete',
        file: 'task_complete.m4a',
        title: '完工',
        line: '主公，此战大捷，编译已成！'
      },
      'task.error': {
        category: 'task.error',
        file: 'task_error.m4a',
        title: '告警 / 额度墙',
        line: '粮草告急，速派援军！'
      }
    }
  },
  warcraft: {
    id: 'warcraft',
    icon: '🔨',
    displayName: '魔兽苦工致敬包',
    shortName: '魔兽苦工',
    description: '经典 RTS 苦工英文人声配铁砧、号角与战鼓拟音。',
    cues: {
      'task.working': {
        category: 'task.working',
        file: 'task_working.m4a',
        title: '开工',
        line: 'Work, work.'
      },
      'input.required': {
        category: 'input.required',
        file: 'input_required.m4a',
        title: '等你拍板',
        line: 'Something need doing?'
      },
      'task.complete': {
        category: 'task.complete',
        file: 'task_complete.m4a',
        title: '完工',
        line: "Job's done!"
      },
      'task.error': {
        category: 'task.error',
        file: 'task_error.m4a',
        title: '告警 / 额度墙',
        line: 'Me not that kind of orc!'
      }
    }
  },
  zen: {
    id: 'zen',
    icon: '🪵',
    displayName: '禅意木鱼 & 心流包',
    shortName: '禅意木鱼',
    description: '零人声纯器乐：双声木鱼、528Hz 颂钵清磬、五声音阶风铃与柔和脉冲。',
    cues: {
      'task.working': {
        category: 'task.working',
        file: 'task_working.m4a',
        title: '开工',
        line: '温润双声木鱼'
      },
      'input.required': {
        category: 'input.required',
        file: 'input_required.m4a',
        title: '等你拍板',
        line: '528Hz 颂钵清磬'
      },
      'task.complete': {
        category: 'task.complete',
        file: 'task_complete.m4a',
        title: '完工',
        line: '五声音阶风铃'
      },
      'task.error': {
        category: 'task.error',
        file: 'task_error.m4a',
        title: '告警 / 额度墙',
        line: '低频柔和脉冲'
      }
    }
  }
}

export const VOICE_PACK_LIST: readonly VoicePackMeta[] = [
  VOICE_PACKS.sanguo,
  VOICE_PACKS.warcraft,
  VOICE_PACKS.zen
]

export const SOUND_CATEGORIES: readonly SoundCategory[] = [
  'task.working',
  'input.required',
  'task.complete',
  'task.error'
]

export function normalizeVoicePack(value: unknown): VoicePackId {
  if (typeof value !== 'string') return 'sanguo'
  const v = value.trim().toLowerCase()
  if (v === 'sanguo' || v === 'strategist' || v === 'three_kingdoms' || v === 'three-kingdoms') return 'sanguo'
  if (v === 'warcraft' || v === 'peon' || v === 'orc') return 'warcraft'
  if (v === 'zen' || v === 'muyu' || v === 'woodfish') return 'zen'
  return 'sanguo'
}

export function mapAgentStateToSoundCategory(
  state: 'working' | 'blocked' | 'waiting' | 'done',
  outcome?: string
): SoundCategory {
  if (state === 'working') return 'task.working'
  if (state === 'blocked' || state === 'waiting') return 'input.required'
  if (outcome === 'failure') return 'task.error'
  return 'task.complete'
}

export class SoundThrottle {
  private lastPlayedAt = new Map<SoundCategory, number>()

  shouldPlay(
    category: SoundCategory,
    nowMs: number,
    cooldownSec: number,
    options?: { muted?: boolean; force?: boolean }
  ): { allowed: boolean; throttled: boolean; muted: boolean } {
    if (options?.muted) {
      return { allowed: false, throttled: false, muted: true }
    }
    if (options?.force || cooldownSec <= 0) {
      this.lastPlayedAt.set(category, nowMs)
      return { allowed: true, throttled: false, muted: false }
    }
    const prev = this.lastPlayedAt.get(category)
    if (prev !== undefined && nowMs - prev < cooldownSec * 1000) {
      return { allowed: false, throttled: true, muted: false }
    }
    this.lastPlayedAt.set(category, nowMs)
    return { allowed: true, throttled: false, muted: false }
  }

  reset(): void {
    this.lastPlayedAt.clear()
  }
}
