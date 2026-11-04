package com.kuro.reader.tts;

import android.content.Context;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * vendored 副本，源自 @capacitor-community/text-to-speech v8（Android 侧实现）。
 * 落地原因（上游缺陷，本仓库听书挂死根因之一）：
 * 1. 上游 UtteranceProgressListener 只覆写 onDone/onError/onRangeStart——API 23 起
 *    utterance 被 stop() 中断只回调 onStop，永远到不了 onDone/onError；
 * 2. 上游 stop() 直接 requests.clear() 丢弃在途回调——PluginCall 永不 resolve/reject，
 *    JS 侧 await plugin.speak 永久挂死；且每次 QUEUE_FLUSH speak 前内部先 stop() 又清一遍。
 * 本副本改造：onStop 映射为 onStopped 终态；stop() 逐个通知在途回调后再清表。
 * tts.* 的 binder 调用仍在调用线程执行（与上游一致）；「CapacitorPlugins 共享线程被
 * binder 阻塞」的候选待运行时证据（dumpsys 线程栈）证实后再迁专属 HandlerThread。
 */
public class KuroTextToSpeech implements android.speech.tts.TextToSpeech.OnInitListener {

    public static final String LOG_TAG = "KuroTextToSpeech";

    private final Context context;
    private android.speech.tts.TextToSpeech tts = null;
    private int initializationStatus;
    /** 在途 utterance 回调表（键 = utteranceId = PluginCall callbackId） */
    private final Map<String, SpeakResultCallback> requests = new HashMap<>();

    KuroTextToSpeech(Context context) {
        this.context = context;
        try {
            tts = new android.speech.tts.TextToSpeech(context, this);
            tts.setOnUtteranceProgressListener(
                new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                        // 起播事件暂不经桥转发（JS 侧按调用即起播语义处理，见 nativeTtsEngine）
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        SpeakResultCallback callback;
                        synchronized (requests) {
                            callback = requests.remove(utteranceId);
                        }
                        if (callback != null) {
                            callback.onDone();
                        }
                    }

                    @Override
                    public void onError(String utteranceId) {
                        SpeakResultCallback callback;
                        synchronized (requests) {
                            callback = requests.remove(utteranceId);
                        }
                        if (callback != null) {
                            callback.onError();
                        }
                    }

                    @Override
                    public void onStop(String utteranceId, boolean interrupted) {
                        // API 23+：utterance 被 stop() 中断（含系统 TTS 服务回收/重启）。
                        // 上游不覆写本方法 → 在途回调既不到 onDone 也到不了 onError
                        SpeakResultCallback callback;
                        synchronized (requests) {
                            callback = requests.remove(utteranceId);
                        }
                        if (callback != null) {
                            callback.onStopped();
                        }
                    }
                }
            );
        } catch (Exception ex) {
            Log.d(LOG_TAG, ex.getLocalizedMessage() == null ? "init failed" : ex.getLocalizedMessage());
        }
    }

    @Override
    public void onInit(int status) {
        this.initializationStatus = status;
    }

    public void speak(
        String text,
        String lang,
        float rate,
        float pitch,
        float volume,
        String callbackId,
        SpeakResultCallback resultCallback
    ) {
        // 等价 QUEUE_FLUSH（上游默认）：新一轮先 stop 旧播报——stop 会逐个 reject 在途
        // call，旧 speak 的 JS promise 以「取消」终态落定而非永久 pending
        stop();
        synchronized (requests) {
            requests.put(callbackId, resultCallback);
        }

        Locale locale = Locale.forLanguageTag(lang);

        android.os.Bundle ttsParams = new android.os.Bundle();
        ttsParams.putSerializable(android.speech.tts.TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, callbackId);
        ttsParams.putSerializable(android.speech.tts.TextToSpeech.Engine.KEY_PARAM_VOLUME, volume);

        tts.setLanguage(locale);
        tts.setSpeechRate(rate);
        tts.setPitch(pitch);
        tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, ttsParams, callbackId);
    }

    public void stop() {
        tts.stop();
        // 上游此处 requests.clear() 直接丢弃在途回调 → PluginCall 永不 settle。
        // 改为逐个通知取消终态后再清表：任何在途的 speak promise 都有落点
        Map<String, SpeakResultCallback> pending;
        synchronized (requests) {
            if (requests.isEmpty()) {
                return;
            }
            pending = new HashMap<>(requests);
            requests.clear();
        }
        for (SpeakResultCallback callback : pending.values()) {
            callback.onStopped();
        }
    }

    public boolean isAvailable() {
        return tts != null && initializationStatus == android.speech.tts.TextToSpeech.SUCCESS;
    }

    public boolean isLanguageSupported(String lang) {
        if (tts == null) {
            return false;
        }
        Locale locale = Locale.forLanguageTag(lang);
        int result = tts.isLanguageAvailable(locale);
        return result == android.speech.tts.TextToSpeech.LANG_AVAILABLE
            || result == android.speech.tts.TextToSpeech.LANG_COUNTRY_AVAILABLE
            || result == android.speech.tts.TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE;
    }

    public void onDestroy() {
        if (tts == null) {
            return;
        }
        tts.stop();
        tts.shutdown();
    }
}
