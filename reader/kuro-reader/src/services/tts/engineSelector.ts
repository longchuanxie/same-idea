import { NativeTtsEngine, isNativeTtsAvailable } from './nativeTtsEngine';
import { PiperEngine, isPiperDownloading, resetPiperEngineState } from './piperEngine';
import { ServerTtsEngine } from './serverTtsEngine';
import { SupertonicEngine, isSupertonicDownloading, resetSupertonicEngineState } from './supertonicEngine';
import type { TtsEngine, TtsEngineSetting } from './types';
import { WebSpeechEngine, isWebSpeechSupported } from './webSpeechEngine';

export type { TtsEngineSetting } from './types';

export interface TtsEngineConfig {
  engine: TtsEngineSetting;
  serverUrl: string;
  serverModel: string;
  serverVoice: string;
}

let systemEngine: WebSpeechEngine | null = null;
let nativeEngine: NativeTtsEngine | null = null;
let piperEngine: PiperEngine | null = null;
let supertonicEngine: SupertonicEngine | null = null;

function getSystemEngine(): TtsEngine {
  systemEngine ??= new WebSpeechEngine();
  return systemEngine;
}

function getNativeEngine(): TtsEngine {
  nativeEngine ??= new NativeTtsEngine();
  return nativeEngine;
}

function getPiperEngine(): TtsEngine {
  piperEngine ??= new PiperEngine();
  return piperEngine;
}

function getSupertonicEngine(): TtsEngine {
  supertonicEngine ??= new SupertonicEngine();
  return supertonicEngine;
}

/** 神经网络引擎在任何浏览器环境可用（WASM/模型在 speak 时按需加载），移动端最稳的兜底 */
export function isNeuralSupported(): boolean {
  return typeof window !== 'undefined';
}

function getAutoEngine(): TtsEngine {
  // 可用性链：App 内 WebView 无 Web Speech → 系统语音引擎（Android 系统 TTS）；
  // 浏览器连 speechSynthesis 都没有（少数国产内核）→ 神经网络离线语音兜底
  if (isNativeTtsAvailable()) return getNativeEngine();
  if (isWebSpeechSupported()) return getSystemEngine();
  return getPiperEngine();
}

/** 重置全部引擎单例与引擎模块级缓存（pipePromise/sessionPromise 等）。
 *  供编排器在「无 phase + 连续多次 poke 无推进」的分级升级时解堵死队列：
 *  切走再切回拿到同一个死单例的问题随之消失。phase 豁免由调用方保证——
 *  进行中的下载/管线构建不会被此路径误杀。 */
export function resetTtsEngineSingletons(): void {
  systemEngine?.dispose();
  nativeEngine?.dispose();
  piperEngine?.dispose();
  supertonicEngine?.dispose();
  systemEngine = null;
  nativeEngine = null;
  piperEngine = null;
  supertonicEngine = null;
  resetPiperEngineState();
  resetSupertonicEngineState();
}

/**
 * 解析可用的 TTS 引擎。
 * 不可用的设置(空服务地址、Web 端选系统语音引擎等)静默降级到 auto 语义;
 * 引擎实例全部轻量构造,重资源由引擎内部在 speak 时动态加载。
 */
export function resolveEngine(config: TtsEngineConfig): TtsEngine {
  switch (config.engine) {
    case 'system':
      // 安卓 WebView 即使暴露 speechSynthesis 也无声（实测），按不支持处理回退 auto 链
      return isWebSpeechSupported() && !isNativeTtsAvailable() ? getSystemEngine() : getAutoEngine();
    case 'native':
      return isNativeTtsAvailable() ? getNativeEngine() : getAutoEngine();
    case 'neural':
      // 模型未就绪且下载进行中（首次启用经确认框直启）：临时走 auto 链引擎朗读，
      // 下载完成后编排器 refreshEngine() 热切回真引擎——兑现确认框的系统语音承诺
      return isPiperDownloading() ? getAutoEngine() : getPiperEngine();
    case 'supertonic':
      // 试验档：不进 auto 链，显式选择才用（模型 262MB，首次启用前由调用方确认）；
      // 下载/构建期间同构走临时引擎
      return isSupertonicDownloading() ? getAutoEngine() : getSupertonicEngine();
    case 'server': {
      const server = new ServerTtsEngine({
        url: config.serverUrl,
        model: config.serverModel,
        voice: config.serverVoice,
      });
      return server.isAvailable() ? server : getAutoEngine();
    }
    case 'auto':
    default:
      return getAutoEngine();
  }
}
