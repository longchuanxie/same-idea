import { describe, expect, it, vi, beforeEach } from 'vitest'

// piper/supertonic 模块 mock：isXxxDownloading 可控（phase-aware 解析的判据），
// 引擎类给出可识别的桩（单例重置断言用）
const piperState = vi.hoisted(() => ({ downloading: false }))
const supertonicState = vi.hoisted(() => ({ downloading: false }))

vi.mock('./piperEngine', () => ({
  PiperEngine: class StubPiperEngine {
    readonly id = 'neural' as const
    readonly label = '神经网络'
    isAvailable = () => true
    speak = vi.fn()
    pause = vi.fn()
    resume = vi.fn()
    cancel = vi.fn()
    dispose = vi.fn()
  },
  isPiperDownloading: () => piperState.downloading,
  isPiperBusy: () => piperState.downloading,
  resetPiperEngineState: vi.fn(),
}))

vi.mock('./supertonicEngine', () => ({
  SupertonicEngine: class StubSupertonicEngine {
    readonly id = 'supertonic' as const
    readonly label = 'Supertonic'
    isAvailable = () => true
    speak = vi.fn()
    pause = vi.fn()
    resume = vi.fn()
    cancel = vi.fn()
    dispose = vi.fn()
  },
  isSupertonicDownloading: () => supertonicState.downloading,
  resetSupertonicEngineState: vi.fn(),
  setSupertonicVoice: vi.fn(),
}))

import { resetTtsEngineSingletons, resolveEngine } from './engineSelector'

beforeEach(() => {
  piperState.downloading = false
  supertonicState.downloading = false
  resetTtsEngineSingletons()
})

describe('resolveEngine phase-aware 临时引擎（确认框承诺的兑现前提）', () => {
  const config = { serverUrl: '', serverModel: '', serverVoice: '' }

  it('neural 模型未就绪且下载中：返回 auto 链临时引擎（原生平台即系统语音）', () => {
    vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn() })
    try {
      piperState.downloading = true
      const engine = resolveEngine({ ...config, engine: 'neural' })
      // Web 测试环境无原生：auto 链落到浏览器语音（原生平台即 native 引擎）
      expect(engine.id).toBe('system')
      expect(engine.id).not.toBe('neural')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('supertonic 下载/构建中同构走临时引擎', () => {
    vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn() })
    try {
      supertonicState.downloading = true
      expect(resolveEngine({ ...config, engine: 'supertonic' }).id).not.toBe('supertonic')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('模型就绪（无下载在途）：显式选择直取真引擎，不经临时引擎', () => {
    vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn() })
    try {
      expect(resolveEngine({ ...config, engine: 'neural' }).id).toBe('neural')
      expect(resolveEngine({ ...config, engine: 'supertonic' }).id).toBe('supertonic')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('resetTtsEngineSingletons（死队列解堵）', () => {
  const config = { engine: 'neural' as const, serverUrl: '', serverModel: '', serverVoice: '' }

  it('重置后 resolveEngine 拿到新实例（切走再切回不再是同一个死队列）', () => {
    const before = resolveEngine(config)
    resetTtsEngineSingletons()
    const after = resolveEngine(config)
    expect(after.id).toBe('neural')
    expect(after).not.toBe(before)
  })

  it('重置会 dispose 在途单例并清理引擎模块级缓存', async () => {
    const { resetPiperEngineState } = await import('./piperEngine')
    const { resetSupertonicEngineState } = await import('./supertonicEngine')
    const engine = resolveEngine(config) as unknown as { dispose: ReturnType<typeof vi.fn> }
    resetTtsEngineSingletons()
    expect(engine.dispose).toHaveBeenCalledTimes(1)
    expect(resetPiperEngineState).toHaveBeenCalled()
    expect(resetSupertonicEngineState).toHaveBeenCalled()
  })
})
