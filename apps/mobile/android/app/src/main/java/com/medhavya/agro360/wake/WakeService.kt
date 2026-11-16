package com.medhavya.agro360.wake

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.medhavya.agro360.R

/**
 * Foreground service (type microphone) that listens for "Hey Agro". On a hit it stops the spotter and
 * releases the microphone (state "paused") so the WebView's speech capture can use it; resume() re-opens it.
 * Never throws to the system: every failure ends as WakeBus.ERROR plus a stopped service.
 */
class WakeService : Service() {
    private var cfg: WakeConfig? = null
    private var spotter: KeywordSpotter? = null

    @Volatile private var worker: Thread? = null

    @Volatile private var running = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START, ACTION_RESUME -> begin()
            else -> shutdown(WakeBus.STOPPED, null) // ACTION_STOP, or a null/unknown intent
        }
        return START_NOT_STICKY
    }

    private fun begin() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            // startForeground(type=microphone) would throw SecurityException; fail cleanly instead.
            shutdown(WakeBus.ERROR, "permission-denied")
            return
        }
        try {
            ensureChannel()
            val n = notification(getString(R.string.wake_listening))
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            } else {
                startForeground(NOTIFICATION_ID, n)
            }
        } catch (e: Exception) {
            // SecurityException / ForegroundServiceStartNotAllowedException: app not visible, or permission revoked.
            shutdown(WakeBus.ERROR, "not-allowed")
            return
        }
        if (running) return
        running = true
        val t = Thread({ listenLoop() }, "agro-wake")
        worker = t
        t.start()
    }

    private fun listenLoop() {
        var record: AudioRecord? = null
        try {
            val c = cfg ?: WakeConfig.load(assets).also { cfg = it }
            val sp = spotter ?: createSpotter(c).also { spotter = it }
            val chunk = c.sampleRate * c.chunkMs / 1000
            val minBuf = AudioRecord.getMinBufferSize(c.sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuf <= 0) throw IllegalStateException("mic-failed")
            @Suppress("MissingPermission") // checked in begin()
            val rec = AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                c.sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, chunk * 2 * 4),
            )
            record = rec
            if (rec.state != AudioRecord.STATE_INITIALIZED) throw IllegalStateException("mic-failed")
            rec.startRecording()
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IllegalStateException("mic-failed")
            WakeBus.setState(WakeBus.LISTENING)

            val stream = sp.createStream("")
            val shorts = ShortArray(chunk)
            val floats = FloatArray(chunk)
            val startedAt = SystemClock.elapsedRealtime()
            var hit: String? = null
            try {
                while (running && hit == null) {
                    val n = rec.read(shorts, 0, chunk)
                    if (n < 0) throw IllegalStateException("mic-failed")
                    for (i in 0 until n) floats[i] = shorts[i] / 32768f
                    stream.acceptWaveform(if (n == chunk) floats else floats.copyOf(n), c.sampleRate)
                    while (sp.isReady(stream)) sp.decode(stream)
                    val kw = sp.getResult(stream).keyword
                    if (kw.isNotEmpty()) {
                        sp.reset(stream)
                        // cooldown after (re)start: ignore the tail of the user's own speech / our own beep
                        if (SystemClock.elapsedRealtime() - startedAt >= c.cooldownMs) hit = kw
                    }
                }
            } finally {
                stream.release()
            }
            if (hit != null) {
                // Release the mic BEFORE telling JS, so its speech capture can open it immediately.
                try {
                    rec.stop()
                } catch (_: Exception) {
                }
                rec.release()
                record = null
                running = false
                updateNotification(getString(R.string.wake_heard))
                WakeBus.setState(WakeBus.PAUSED)
                WakeBus.wake(hit, System.currentTimeMillis())
            }
        } catch (e: UnsatisfiedLinkError) {
            fail("model-failed")
        } catch (e: IllegalStateException) {
            fail(if (e.message == "mic-failed") "mic-failed" else "start-failed")
        } catch (e: Exception) {
            fail(if (e is java.io.IOException) "model-failed" else "start-failed")
        } finally {
            try {
                record?.stop()
            } catch (_: Exception) {
            }
            record?.release()
        }
    }

    private fun createSpotter(c: WakeConfig): KeywordSpotter {
        val d = WakeConfig.MODEL_DIR
        val model = OnlineModelConfig(
            transducer = OnlineTransducerModelConfig(
                encoder = d + "encoder-epoch-12-avg-2-chunk-16-left-64.onnx",
                decoder = d + "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
                joiner = d + "joiner-epoch-12-avg-2-chunk-16-left-64.onnx",
            ),
            tokens = d + "tokens.txt",
            modelType = "zipformer2",
            numThreads = c.numThreads,
            provider = "cpu",
        )
        val config = KeywordSpotterConfig(
            featConfig = FeatureConfig(sampleRate = c.sampleRate, featureDim = 80),
            modelConfig = model,
            maxActivePaths = c.maxActivePaths,
            keywordsFile = WakeConfig.KEYWORDS,
            keywordsScore = c.keywordsScore,
            keywordsThreshold = c.keywordsThreshold,
            numTrailingBlanks = c.numTrailingBlanks,
        )
        return KeywordSpotter(assetManager = assets, config = config)
    }

    private fun fail(code: String) {
        running = false
        shutdown(WakeBus.ERROR, code)
    }

    /** Ends everything; the state is reported once, after the notification is gone. */
    private fun shutdown(state: String, error: String?) {
        running = false
        val w = worker
        worker = null
        if (w != null && w !== Thread.currentThread()) {
            try {
                w.join(1500)
            } catch (_: InterruptedException) {
            }
        }
        try {
            spotter?.release()
        } catch (_: Throwable) {
        }
        spotter = null
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
        WakeBus.setState(state, error)
        stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        shutdown(WakeBus.STOPPED, null) // privacy: no listening after the user swipes the app away
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        running = false
        try {
            spotter?.release()
        } catch (_: Throwable) {
        }
        spotter = null
        super.onDestroy()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            val ch = NotificationChannel(CHANNEL_ID, getString(R.string.wake_channel), NotificationManager.IMPORTANCE_LOW)
            ch.setShowBadge(false)
            nm.createNotificationChannel(ch)
        }
    }

    private fun notification(text: String): Notification {
        val open = Intent(Intent.ACTION_VIEW, Uri.parse("agro360://listen")).setPackage(packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val openPi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop = Intent(this, WakeService::class.java).setAction(ACTION_STOP)
        val stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setContentIntent(openPi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.wake_stop), stopPi)
            .build()
    }

    private fun updateNotification(text: String) {
        try {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(text))
        } catch (_: Exception) {
        }
    }

    companion object {
        const val ACTION_START = "com.medhavya.agro360.wake.START"
        const val ACTION_RESUME = "com.medhavya.agro360.wake.RESUME"
        const val ACTION_STOP = "com.medhavya.agro360.wake.STOP"
        private const val CHANNEL_ID = "agro_wake"
        private const val NOTIFICATION_ID = 3601

        /** Called from the visible activity. Returns an error code, or null when the start was accepted. */
        fun send(context: Context, action: String): String? {
            return try {
                val i = Intent(context, WakeService::class.java).setAction(action)
                if (action == ACTION_STOP) context.startService(i) else ContextCompat.startForegroundService(context, i)
                null
            } catch (e: Exception) {
                // SecurityException, or IllegalStateException / ForegroundServiceStartNotAllowedException (app not visible)
                "not-allowed"
            }
        }
    }
}
