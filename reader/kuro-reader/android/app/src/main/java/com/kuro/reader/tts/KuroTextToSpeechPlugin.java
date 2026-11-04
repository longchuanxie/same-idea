package com.kuro.reader.tts;

import android.util.Log;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 系统语音引擎插件（vendored 副本，注册名 KuroTextToSpeech——与社区版
 * TextToSpeech 同名双注册冲突的规避；JS 侧薄 wrapper 见 nativeTtsEngine.ts）。
 *
 * 与上游 @capacitor-community/text-to-speech 的行为差异（听书挂死根治）：
 * - onStop（utterance 被 stop 中断）映射为 reject(code=CANCELLED)：JS 归一 TtsCancelledError；
 * - stop() 逐个 reject 在途 call 而非静默丢弃：await speak 永不挂死；
 * - 精简为 speak/stop 两个方法（本仓库只用这两个，其余上游能力不带入）。
 */
@CapacitorPlugin(name = "KuroTextToSpeech")
public class KuroTextToSpeechPlugin extends Plugin {

    public static final String LOG_TAG = "KuroTextToSpeechPlugin";

    public static final String ERROR_UTTERANCE = "Failed to read text.";
    public static final String ERROR_UNSUPPORTED_LANGUAGE = "This language is not supported.";
    public static final String ERROR_STOPPED = "utterance stopped";
    public static final String CODE_STOPPED = "CANCELLED";

    private KuroTextToSpeech implementation;

    @Override
    public void load() {
        implementation = new KuroTextToSpeech(getContext());
    }

    @PluginMethod
    public void speak(PluginCall call) {
        boolean isAvailable = implementation.isAvailable();
        if (!isAvailable) {
            call.unavailable("Not yet initialized or not available on this device.");
            return;
        }

        String text = call.getString("text", "");
        String lang = call.getString("lang", "zh-CN");
        Float rate = call.getFloat("rate", 1.0f);
        Float pitch = call.getFloat("pitch", 1.0f);
        Float volume = call.getFloat("volume", 1.0f);

        boolean isLanguageSupported = implementation.isLanguageSupported(lang);
        if (!isLanguageSupported) {
            call.reject(ERROR_UNSUPPORTED_LANGUAGE);
            return;
        }

        SpeakResultCallback resultCallback = new SpeakResultCallback() {
            @Override
            public void onDone() {
                call.resolve();
            }

            @Override
            public void onError() {
                call.reject(ERROR_UTTERANCE);
            }

            @Override
            public void onStopped() {
                call.reject(ERROR_STOPPED, CODE_STOPPED);
            }
        };

        try {
            implementation.speak(
                text,
                lang,
                rate != null ? rate : 1.0f,
                pitch != null ? pitch : 1.0f,
                volume != null ? volume : 1.0f,
                call.getCallbackId(),
                resultCallback
            );
        } catch (Exception ex) {
            String message = ex.getLocalizedMessage();
            call.reject(message == null ? "speak failed" : message);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        boolean isAvailable = implementation.isAvailable();
        if (!isAvailable) {
            call.unavailable("Not yet initialized or not available on this device.");
            return;
        }
        try {
            implementation.stop();
            call.resolve();
        } catch (Exception ex) {
            String message = ex.getLocalizedMessage();
            Log.w(LOG_TAG, "stop failed", ex);
            call.reject(message == null ? "stop failed" : message);
        }
    }

    @Override
    protected void handleOnDestroy() {
        implementation.onDestroy();
    }
}
