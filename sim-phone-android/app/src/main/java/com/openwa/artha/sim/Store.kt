package com.openwa.artha.sim

import android.content.Context
import android.content.SharedPreferences

/** What the app remembers, in its own private storage that no other app can read and that is never backed up. */
class Store(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("link", Context.MODE_PRIVATE)

    val server: String? get() = prefs.getString("server", null)
    val token: String? get() = prefs.getString("token", null)
    val isPaired get() = token != null

    fun pair(server: String, token: String) = prefs.edit().putString("server", server).putString("token", token).apply()

    fun unpair() {
        prefs.edit().clear().apply()
        sentSms.clear()
    }

    /** Whether the key this phone was paired with may start AI calls, as the server last said. */
    var aiAllowed: Boolean
        get() = prefs.getBoolean("ai_allowed", true)
        set(value) = prefs.edit().putBoolean("ai_allowed", value).apply()

    /** The largest call-history row id Artha has stored. */
    var historyAck: Long
        get() = prefs.getLong("history_ack", 0)
        set(value) = prefs.edit().putLong("history_ack", value).apply()

    /** The SIM chosen on the Phone and SMS tabs, or -1 for the phone's own choice. */
    var chosenSim: Int
        get() = prefs.getInt("chosen_sim", -1)
        set(value) = prefs.edit().putInt("chosen_sim", value).apply()

    val sentSms = SentSms(prefs.getString("sent_sms", null)) { prefs.edit().putString("sent_sms", it).apply() }

    val outbox = Outbox(prefs.getString("outbox", null)) { prefs.edit().putString("outbox", it).apply() }
}
