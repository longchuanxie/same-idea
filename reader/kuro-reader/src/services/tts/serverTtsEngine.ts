import { playBlob, type BlobPlaybackControls } from './blobPlayback';
import { withTimeoutMs } from './timeout';
import type { TtsEngine, TtsSpeakContext, TtsSpeakHandlers } from './types';

export interface ServerTtsConfig {
  url: string;
  model: string;
  voice: string;
}

/** 单次合成请求的兜底时限：自部署服务半开连接/挂起时按超时报错，不再永久 pending */
const SPEECH_REQUEST_TIMEOUT_MS = 30000;

/** 规范化用户输入的服务地址:补 http:// 协议、去尾部斜杠(手法同 cloudStorage) */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

/**
 * 自定义服务端引擎:OpenAI 兼容 /v1/audio/speech 接口,
 * 可对接 GPT-SoVITS(转接层)、fish-speech、alltalk 等自部署 TTS 服务。
 */
export class ServerTtsEngine implements TtsEngine {
  readonly id = 'server' as const;
  readonly label = '自定义服务';
  private tokenRef = 0;
  private playback: BlobPlaybackControls | null = null;
  /** 后台预取产物（speed 参与服务端合成，缓存键 = 文本 × 倍速） */
  private prefetch: { text: string; rate: number; promise: Promise<Blob> } | null = null;
  /** 在途合成请求的 abort 控制器：cancel 时中断底层 fetch（每键全量重播不再堆积旧请求） */
  private abortController: AbortController | null = null;

  /** 配置签名（规范化 url+model+voice）：编排器据此比对「配置未变不重启」 */
  readonly configKey: string;

  constructor(private readonly config: ServerTtsConfig) {
    this.configKey = `${normalizeServerUrl(config.url)}|${config.model}|${config.voice}`;
  }

  isAvailable(): boolean {
    return normalizeServerUrl(this.config.url).length > 0;
  }

  /** 当前分块播放期间后台预取下一分块音频，消除块间网络等待 */
  prepare(text: string, ctx: TtsSpeakContext): void {
    if (this.prefetch?.text === text && this.prefetch.rate === ctx.rate) return;
    const promise = this.fetchSpeech(text, ctx);
    promise.catch(() => undefined); // 未被消费的预取失败静默；speak 消费时按原路径报错
    this.prefetch = { text, rate: ctx.rate, promise };
  }

  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void {
    const token = ++this.tokenRef;
    void this.speakAsync(text, ctx, handlers, token);
  }

  private async fetchSpeech(text: string, ctx: TtsSpeakContext): Promise<Blob> {
    const base = normalizeServerUrl(this.config.url);
    const controller = new AbortController();
    this.abortController = controller;
    try {
      const response = await withTimeoutMs(
        fetch(`${base}/v1/audio/speech`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.config.model || 'tts-1',
            voice: this.config.voice || 'alloy',
            input: text,
            speed: ctx.rate,
            response_format: 'mp3',
          }),
          signal: controller.signal,
        }),
        SPEECH_REQUEST_TIMEOUT_MS,
        `TTS 服务请求超时（${SPEECH_REQUEST_TIMEOUT_MS / 1000}s）`
      );
      if (!response.ok) throw new Error(`TTS 服务返回 ${response.status}`);
      return await withTimeoutMs(response.blob(), SPEECH_REQUEST_TIMEOUT_MS, 'TTS 服务响应读取超时');
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private async speakAsync(
    text: string,
    ctx: TtsSpeakContext,
    handlers: TtsSpeakHandlers,
    token: number
  ): Promise<void> {
    // 命中同文本同倍速的预取产物则直接取用，否则现场请求
    const prefetch = this.prefetch?.text === text && this.prefetch.rate === ctx.rate
      ? this.prefetch.promise
      : null;
    this.prefetch = null;
    try {
      const blob = await (prefetch ?? this.fetchSpeech(text, ctx));
      if (token !== this.tokenRef) return;
      this.playback = playBlob(blob, ctx, {
        onDone: () => {
          this.playback = null;
          handlers.onDone();
        },
        onError: (error) => {
          this.playback = null;
          handlers.onError(error);
        },
      }, () => token !== this.tokenRef);
    } catch (error) {
      if (token !== this.tokenRef) return;
      handlers.onError(error instanceof Error ? error : new Error('TTS 服务请求失败'));
    }
  }

  pause(): void {
    this.playback?.pause();
  }

  resume(): void {
    this.playback?.resume();
  }

  cancel(): void {
    this.tokenRef += 1;
    // 中断在途合成请求（播放中改配置每键重启时，旧 fetch 不再白白堆积）
    this.abortController?.abort();
    this.abortController = null;
    this.playback?.stop();
    this.playback = null;
  }

  dispose(): void {
    this.cancel();
    this.prefetch = null;
  }
}
