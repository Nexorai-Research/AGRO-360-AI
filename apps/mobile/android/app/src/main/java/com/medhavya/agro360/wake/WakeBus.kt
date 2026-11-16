package com.medhavya.agro360.wake

/** In-process hand-off between WakeService (foreground service) and AgroWakePlugin (JS bridge). Same process, so plain statics are enough. */
object WakeBus {
    interface Listener {
        fun onWake(keyword: String, at: Long)
        fun onState(state: String, error: String?)
    }

    const val STOPPED = "stopped"
    const val LISTENING = "listening"
    const val PAUSED = "paused"
    const val ERROR = "error"

    @Volatile var listener: Listener? = null

    @Volatile var state: String = STOPPED
        private set

    @Volatile var error: String? = null
        private set

    fun setState(next: String, err: String? = null) {
        state = next
        error = err
        listener?.onState(next, err)
    }

    fun wake(keyword: String, at: Long) {
        listener?.onWake(keyword, at)
    }
}
