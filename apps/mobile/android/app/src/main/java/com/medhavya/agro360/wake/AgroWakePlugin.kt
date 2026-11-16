package com.medhavya.agro360.wake

import android.Manifest
import android.content.pm.PackageManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.Locale

/** JS API: start / stop / resume / status, events 'wake' and 'state'. See plugins/agro-wake/src/definitions.ts. */
@CapacitorPlugin(
    name = "AgroWake",
    permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")],
)
class AgroWakePlugin : Plugin() {
    @Volatile private var visible = true

    private val bus = object : WakeBus.Listener {
        override fun onWake(keyword: String, at: Long) {
            val o = JSObject()
            o.put("keyword", keyword)
            o.put("at", at)
            notifyListeners("wake", o)
        }

        override fun onState(state: String, error: String?) {
            notifyListeners("state", statusObject())
        }
    }

    // Android's own text-to-speech: the WebView has no speechSynthesis, so replies are spoken through this.
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false

    override fun load() {
        WakeBus.listener = bus
        tts = TextToSpeech(context) { status -> ttsReady = status == TextToSpeech.SUCCESS }
    }

    override fun handleOnStart() {
        visible = true
    }

    override fun handleOnStop() {
        visible = false
    }

    override fun handleOnDestroy() {
        if (WakeBus.listener === bus) WakeBus.listener = null
        tts?.shutdown()
        tts = null
        ttsReady = false
    }

    private fun statusObject(): JSObject {
        val o = JSObject()
        o.put("state", WakeBus.state)
        o.put("available", true)
        WakeBus.error?.let { o.put("error", it) }
        return o
    }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(statusObject())
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micResult")
        } else {
            launch(call, WakeService.ACTION_START)
        }
    }

    @PermissionCallback
    private fun micResult(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            launch(call, WakeService.ACTION_START)
        } else {
            call.reject("permission-denied", "permission-denied")
        }
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        if (WakeBus.state != WakeBus.PAUSED) {
            call.resolve(statusObject()) // nothing to resume (stopped by the user, or still listening)
            return
        }
        launch(call, WakeService.ACTION_RESUME)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        WakeService.send(context, WakeService.ACTION_STOP)
        WakeBus.setState(WakeBus.STOPPED)
        call.resolve(statusObject())
    }

    // ---- one spoken request after a wake (Android's own recogniser; the WebView has no SpeechRecognition) ----
    private var recognizer: SpeechRecognizer? = null

    private fun speechErrorName(code: Int): String =
        when (code) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech"
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission-denied"
            SpeechRecognizer.ERROR_AUDIO -> "mic-failed"
            SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "network"
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
            else -> "speech-failed"
        }

    private fun releaseRecognizer() {
        recognizer?.destroy()
        recognizer = null
    }

    /** Listens for ONE request. Resolves { text }; partial text arrives as 'speech' events { text, final:false }. Rejects with no-speech, network, busy, mic-failed, permission-denied, speech-unavailable. */
    @PluginMethod
    fun listen(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("permission-denied", "permission-denied")
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            call.reject("speech-unavailable", "speech-unavailable")
            return
        }
        val lang = (call.getString("lang") ?: "en-IN").take(16)
        val act = activity
        if (act == null) {
            call.reject("not-allowed", "not-allowed")
            return
        }
        act.runOnUiThread {
            releaseRecognizer()
            val r = SpeechRecognizer.createSpeechRecognizer(context)
            recognizer = r
            r.setRecognitionListener(
                object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {}
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {}
                    override fun onEvent(eventType: Int, params: Bundle?) {}

                    override fun onPartialResults(partialResults: Bundle?) {
                        val t = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: return
                        val o = JSObject()
                        o.put("text", t)
                        o.put("final", false)
                        notifyListeners("speech", o)
                    }

                    override fun onResults(results: Bundle?) {
                        val t = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                        releaseRecognizer()
                        if (t.isEmpty()) {
                            call.reject("no-speech", "no-speech")
                        } else {
                            val o = JSObject()
                            o.put("text", t)
                            call.resolve(o)
                        }
                    }

                    override fun onError(error: Int) {
                        releaseRecognizer()
                        val n = speechErrorName(error)
                        call.reject(n, n)
                    }
                },
            )
            val i =
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                }
            r.startListening(i)
        }
    }

    /** Speaks `text` and resolves when it has been said (or was replaced by a newer one). Rejects with empty, tts-unavailable, tts-failed. */
    @PluginMethod
    fun speak(call: PluginCall) {
        val text = (call.getString("text") ?: "").trim().take(1500)
        if (text.isEmpty()) {
            call.reject("empty", "empty")
            return
        }
        val t = tts
        if (t == null || !ttsReady) {
            call.reject("tts-unavailable", "tts-unavailable")
            return
        }
        t.setLanguage(Locale.forLanguageTag(call.getString("lang") ?: "en-IN")) // a missing voice keeps the current one: better said oddly than not said
        val id = "agro-" + System.nanoTime()
        t.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}

                override fun onDone(utteranceId: String?) {
                    if (utteranceId == id) call.resolve()
                }

                override fun onStop(utteranceId: String?, interrupted: Boolean) {
                    if (utteranceId == id) call.resolve()
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    if (utteranceId == id) call.reject("tts-failed", "tts-failed")
                }
            },
        )
        if (t.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) call.reject("tts-failed", "tts-failed")
    }

    @PluginMethod
    fun stopSpeaking(call: PluginCall) {
        tts?.stop()
        call.resolve()
    }

    @PluginMethod
    fun cancelListen(call: PluginCall) {
        activity?.runOnUiThread { releaseRecognizer() }
        call.resolve()
    }

    private fun launch(call: PluginCall, action: String) {
        if (!visible) {
            // Android 14+: a microphone foreground service may only be started while the app is visible.
            call.reject("not-allowed", "not-allowed")
            return
        }
        askNotificationPermission()
        val err = WakeService.send(context, action)
        if (err != null) {
            WakeBus.setState(WakeBus.ERROR, err)
            call.reject(err, err)
        } else {
            call.resolve(statusObject()) // 'state' events follow once the mic is actually open
        }
    }

    /** Android 13+: without it the service still runs but its notification is hidden. Fire and forget. */
    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return
        val a = activity ?: return
        if (ContextCompat.checkSelfPermission(a, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(a, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 3602)
        }
    }
}
