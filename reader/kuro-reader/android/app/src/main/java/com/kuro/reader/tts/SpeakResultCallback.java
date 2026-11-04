package com.kuro.reader.tts;

/**
 * 单次 speak 的终态回调（vendored 副本内部约定）。
 * 与上游社区版的差异：新增 onStopped——UtteranceProgressListener.onStop（API 23+
 * utterance 被 stop() 中断时唯一会回调的方法）映射为独立终态，由插件层 reject 在途
 * PluginCall，保证任何路径都有终态（JS 侧 await plugin.speak 永不挂死）。
 */
public interface SpeakResultCallback {
    void onDone();

    void onError();

    /** utterance 被 stop()/系统中断（onStop 映射）：归一为取消类拒绝 */
    void onStopped();
}
