package com.openwa.artha.sim

import android.os.Handler
import android.os.Looper
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** The last lines of what happened between this phone and Artha. Kept in memory only, with numbers shortened. */
object BridgeLog {
    private val main = Handler(Looper.getMainLooper())
    val lines = Lines(50)

    /** From any thread. */
    fun add(text: String) {
        val stamp = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        main.post {
            lines.add("$stamp  $text")
            Link.notifyChanged()
        }
    }

    fun clear() {
        lines.clear()
        Link.notifyChanged()
    }

    /** The newest `max` lines, newest first. */
    class Lines(private val max: Int) {
        private val list = ArrayDeque<String>()
        val all: List<String> get() = list.toList()

        fun add(line: String) {
            list.addFirst(line)
            while (list.size > max) list.removeLast()
        }

        fun clear() = list.clear()
    }
}

/** Only the last 4 digits, so the screen does not show whole numbers to whoever holds the phone. */
fun masked(number: String): String {
    val digits = number.filter(Char::isDigit)
    return if (digits.length <= 4) digits.ifEmpty { "?" } else "…" + digits.takeLast(4)
}
