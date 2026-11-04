export type TtsEngineId = 'system' | 'native' | 'neural' | 'server' | 'supertonic';
export type TtsEngineSetting = 'auto' | TtsEngineId;

/**
 * 引擎能力表：对话语调（pitch）与停顿节奏提示（prosodySpeedHint）的支持边界。
 * 纯数据锚点（调度层降级显式化 + 文档锚），无行为消费方：
 * - pitch：仅 system（webSpeechEngine 传 utterance.pitch）与 native（Android TTS 引擎
 *   pitch 参数）支持；neural/server/supertonic 的 speak 入参无音调通道，忽略。
 * - prosodySpeedHint：neural（piper）按文本内标点自然产出停顿，调度层的块间停顿档
 *   可作为提示叠加；server 视模型能力、supertonic v1 模型不支持中文（无中文韵律），
 *   均不承诺。
 * 不支持项照现状静默忽略（能力表使降级显式，供后续对话 speed 微差等增强消费）。
 */
export const TTS_ENGINE_CAPS: Record<TtsEngineId, { pitch: boolean; prosodySpeedHint: boolean }> = {
  system: { pitch: true, prosodySpeedHint: false },
  native: { pitch: true, prosodySpeedHint: false },
  neural: { pitch: false, prosodySpeedHint: true },
  server: { pitch: false, prosodySpeedHint: false },
  supertonic: { pitch: false, prosodySpeedHint: false },
};

export interface TtsSpeakContext {
  /** 倍速:1 / 1.25 / 1.5 / 2 */
  rate: number;
  /** BCP 47 语言标签,如 'zh-CN' */
  lang: string;
  /** 对话语调（1 = 默认/旁白；>1 为对话的略高音调）。不支持音调的引擎忽略 */
  pitch?: number;
}

export interface TtsSpeakHandlers {
  /** 引擎实际开始发声（供编排器解除起播看门狗）；不实现则由编排器按超时兜底 */
  onStart?: () => void;
  /** 自然播完一块 */
  onDone: () => void;
  /** 播报失败;被 cancel 中止时引擎不回调(编排器以会话令牌判定),也可显式抛 TtsCancelledError */
  onError: (error: Error) => void;
}

/** 播放被 cancel 中止:编排器静默处理,不算错误 */
export class TtsCancelledError extends Error {
  constructor() {
    super('tts cancelled');
    this.name = 'TtsCancelledError';
  }
}

/**
 * 系统语音引擎不可用（设备未装/未启用 TTS 引擎,经宽限重试仍初始化失败的终态）。
 * 编排器据此给出「安装系统语音引擎」的出路文案,而不是按一般故障上报。
 */
export class TtsUnavailableError extends Error {
  constructor(message = '本机没有可用的系统语音引擎') {
    super(message);
    this.name = 'TtsUnavailableError';
  }
}

/**
 * 听书播报引擎统一接口。
 * 实现约定:
 * - 构造必须轻量(不得在构造器里加载 SDK/模型),重资源延迟到 speak 内动态 import
 * - speak 为回调式(非 Promise):onDone 之后编排器才会派发下一块
 * - cancel() 后不得再触发任何 handlers 回调,由编排器会话令牌接管推进
 */
export interface TtsEngine {
  readonly id: TtsEngineId;
  readonly label: string;
  isAvailable(): boolean;
  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void;
  /**
   * 后台预合成下一分块（可选，合成型引擎实现）。
   * 编排器在当前分块起播的同时调用，speak 同文本时直接取用产物，消除块间合成间隙。
   * 语义：尽力而为——失败静默，speak 消费时按原路径重新合成/报错。
   */
  prepare?(text: string, ctx: TtsSpeakContext): void;
  /**
   * 播放中的直播放变速（可选）：合成结果与倍速无关的引擎（piper）实现——
   * 返回 true 表示已生效（当前块零重推理）；不支持或无播放对象时返回 false，
   * 编排器退回「取消当前块 + 新倍速重播」路径（speed 合成期生效的引擎不实现）。
   */
  setRate?(rate: number): boolean;
  pause(): void;
  resume(): void;
  cancel(): void;
  dispose(): void;
}
