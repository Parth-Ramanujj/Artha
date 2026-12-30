package com.openwa.artha.sim

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.telecom.Call
import android.telecom.CallAudioState
import android.telecom.DisconnectCause
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telecom.VideoProfile
import org.json.JSONObject
import java.util.UUID

/** A call on this phone, whoever started it. */
class LiveCall(val call: Call, val commandId: String?) {
    val id: String = UUID.randomUUID().toString()
    val isIncoming = call.details.callDirection == Call.Details.DIRECTION_INCOMING
    val number: String get() = call.details.handle?.takeIf { it.scheme == "tel" }?.schemeSpecificPart.orEmpty()

    /** Two or more calls joined into one: Android adds a call of its own for it, without a number. */
    val isJoined get() = call.details.hasProperty(Call.Details.PROPERTY_CONFERENCE)
    val canJoin: Boolean
        get() = call.conferenceableCalls.isNotEmpty() || call.details.can(Call.Details.CAPABILITY_MERGE_CONFERENCE)

    /** Where Artha's voice for this call comes from, and the voice itself once the call is answered. */
    var sound: String? = null
    var voice: CallVoice? = null

    /** The last thing the server was told, so nothing is said twice. */
    var reported: String? = null

    /** Someone talked: the call was answered at least once. */
    var answered = false

    /** A joined call or a part of it. Stays so: when one person leaves, Android turns the rest into a plain call. */
    var ofJoined = false
}

/** The calls going on, for the server and for the call screen. Runs on the main thread, like all of Android's call events. */
@Suppress("DEPRECATION") // CallAudioState and Call.getState: their replacements need Android 14 and 12
@SuppressLint("StaticFieldLeak") // the application's own context
object Calls {
    private const val COMMAND = "com.openwa.artha.sim.COMMAND"
    private const val TONE_MS = 160L
    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())

    val live = mutableListOf<LiveCall>()

    /** Calls asked for with Artha's voice that Android has not started yet: command id to the path of the sound. */
    private val sounds = mutableMapOf<String, String>()

    /** What a person sees as calls: one joined call instead of its parts. */
    val shown get() = live.filter { it.call.parent == null }
    val watchers = mutableSetOf<() -> Unit>()

    /** The last call the person on this phone talked on themselves, until they say how it went or skip it. */
    var toNote: LiveCall? = null
    var service: CallService? = null
    var audio: CallAudioState? = null
        private set

    fun init(context: Context) {
        app = context.applicationContext
    }

    // ── what the server or the screen asks ──

    /** Starts a call for the dashboard. Answers with the reason when it cannot. */
    @SuppressLint("MissingPermission") // Access.canControlCalls checks it
    fun dial(commandId: String, number: String, slot: Int?, sound: String?): String? {
        if (!Access.canControlCalls(app)) return "Artha SIM is not the phone app on this phone"
        // The server sends full numbers only; this keeps codes such as *21# (call forwarding) out for certain.
        if (!Regex("^\\+[1-9]\\d{7,14}$").matches(number)) return "This number cannot be called from here"
        if (live.isNotEmpty()) return "This phone is already in a call"
        val account = if (slot == null) Sims.defaultAccount(app) else Sims.account(app, slot)
        if (account == null) return "There is no such SIM in this phone"
        if (sound != null) {
            if (!Link.voiceReady) return "The call sound helper is not running on the phone"
            sounds.clear() // one call at a time: an older one never started
            sounds[commandId] = sound
        }
        place(number, account, commandId)
        return null
    }

    @SuppressLint("MissingPermission")
    fun place(number: String, account: PhoneAccountHandle? = null, commandId: String? = null) {
        val extras = Bundle()
        account?.let { extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, it) }
        commandId?.let {
            extras.putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, Bundle().apply { putString(COMMAND, it) })
        }
        app.getSystemService(TelecomManager::class.java).placeCall(Uri.fromParts("tel", number, null), extras)
    }

    /** `sound` with "answer": Artha answers and talks on the call, as on a call it dials (see talk). */
    fun act(id: String, action: String, value: String, sound: String? = null): String? {
        val entry = live.find { it.id == id } ?: return "This call has ended"
        val call = entry.call
        when (action) {
            "answer" -> {
                if (sound != null) {
                    if (call.state != Call.STATE_RINGING) return "This call is no longer ringing"
                    if (!Link.voiceReady) return "The call sound helper is not running on the phone"
                    entry.sound = sound
                }
                call.answer(VideoProfile.STATE_AUDIO_ONLY)
            }
            "reject" -> call.reject(false, null)
            "end" -> call.disconnect()
            "hold" -> call.hold()
            "unhold" -> call.unhold()
            "mute" -> service?.setMuted(true)
            "unmute" -> service?.setMuted(false)
            "join" -> {
                val other = call.conferenceableCalls.firstOrNull()
                if (other != null) call.conference(other) else call.mergeConference()
            }
            "dtmf" -> press(call, value)
            "route" -> {
                val route = ROUTES.entries.find { it.value == value }?.key ?: return "Unknown sound output"
                if ((audio?.supportedRouteMask ?: 0) and route == 0) return "This sound output is not connected"
                service?.setAudioRoute(route)
            }
            else -> return "This app is too old for \"$action\""
        }
        return null
    }

    /** One key after another: Android plays a tone until it is told to stop. */
    fun press(call: Call, keys: String) = keys.forEachIndexed { i, key ->
        main.postDelayed({ call.playDtmfTone(key) }, i * TONE_MS * 2)
        main.postDelayed({ call.stopDtmfTone() }, i * TONE_MS * 2 + TONE_MS)
    }

    // ── what Android tells ──

    fun added(call: Call) {
        val entry = LiveCall(call, call.details.intentExtras?.getString(COMMAND))
        entry.sound = sounds.remove(entry.commandId)
        live.add(entry)
        val who = masked(entry.number)
        BridgeLog.add(app.getString(if (entry.isIncoming) R.string.log_call_in else R.string.log_call_out, who))
        call.registerCallback(object : Call.Callback() {
            override fun onStateChanged(call: Call, state: Int) = changed(entry)
            override fun onDetailsChanged(call: Call, details: Call.Details) = changed(entry)
            override fun onConferenceableCallsChanged(call: Call, others: List<Call>) = tell()
            override fun onParentChanged(call: Call, parent: Call?) = tell()
        })
        changed(entry)
        Link.askBrief(entry.number)
    }

    fun removed(call: Call) {
        val entry = live.find { it.call === call } ?: return
        entry.voice?.close()
        if (entry.reported?.startsWith("ended") != true) report(entry, "ended")
        live.remove(entry)
        // Artha's own calls get the AI's summary instead.
        if (entry.answered && entry.sound == null && !entry.ofJoined && entry.number.isNotEmpty()) toNote = entry
        if (!entry.ofJoined) BridgeLog.add(app.getString(R.string.log_call_ended, masked(entry.number)))
        Link.syncHistorySoon(5_000) // Android writes the call into its history a moment later
        if (live.isEmpty()) audio = null
        tell()
    }

    fun audioChanged(state: CallAudioState) {
        audio = state
        live.forEach(::changed)
    }

    private fun changed(entry: LiveCall) {
        if (entry.call.state == Call.STATE_ACTIVE) entry.answered = true
        STATES[entry.call.state]?.let { report(entry, it) }
        talk(entry)
        tell()
    }

    /** Artha starts to talk when the call is answered. Without its voice the call would only be silence, so it ends. */
    private fun talk(entry: LiveCall) {
        val path = entry.sound ?: return
        if (entry.call.state == Call.STATE_DISCONNECTED) entry.voice?.close()
        if (entry.call.state != Call.STATE_ACTIVE || entry.voice != null) return
        entry.voice = Link.voice(path) { main.post { if (entry in live) entry.call.disconnect() } }
    }

    private fun tell() = watchers.toList().forEach { it() }

    private fun report(entry: LiveCall, state: String) {
        // The server knows the calls that were joined; the joined call and its parts would be extra ones.
        if (entry.isJoined || (entry.reported == null && entry.call.parent != null)) entry.ofJoined = true
        if (entry.ofJoined) return
        val talking = state == "active" || state == "holding"
        val muted = talking && audio?.isMuted == true
        val route = if (talking) ROUTES[audio?.route] else null
        val summary = "$state $muted $route"
        if (summary == entry.reported || entry.reported?.startsWith("ended") == true) return
        val isAnswer = state == "active" && entry.reported?.startsWith("active") != true
        entry.reported = summary
        val details = entry.call.details
        val event = JSONObject()
            .put("type", "call")
            .put("deviceCallId", entry.id)
            .put("direction", if (entry.isIncoming) "in" else "out")
            .put("number", entry.number.take(30))
            .put("state", state)
            .put("at", details.connectTimeMillis.takeIf { isAnswer && it > 0 } ?: System.currentTimeMillis())
        entry.commandId?.let { event.put("commandId", it) }
        Sims.slotOf(app, details.accountHandle)?.takeIf { it in 0..3 }?.let { event.put("simSlot", it) }
        if (talking) event.put("muted", muted)
        route?.let { event.put("route", it) }
        if (state == "ended") event.put("endReason", REASONS[details.disconnectCause?.code] ?: "unknown")
        Link.report(event)
    }

    private val STATES = mapOf(
        Call.STATE_DIALING to "dialing",
        Call.STATE_RINGING to "ringing",
        Call.STATE_ACTIVE to "active",
        Call.STATE_HOLDING to "holding",
        Call.STATE_DISCONNECTED to "ended",
    )
    private val REASONS = mapOf(
        DisconnectCause.LOCAL to "local",
        DisconnectCause.REMOTE to "remote",
        DisconnectCause.MISSED to "missed",
        DisconnectCause.REJECTED to "rejected",
        DisconnectCause.BUSY to "busy",
        DisconnectCause.CANCELED to "canceled",
        DisconnectCause.ERROR to "error",
    )
    private val ROUTES = mapOf(
        CallAudioState.ROUTE_EARPIECE to "earpiece",
        CallAudioState.ROUTE_SPEAKER to "speaker",
        CallAudioState.ROUTE_BLUETOOTH to "bluetooth",
        CallAudioState.ROUTE_WIRED_HEADSET to "wired",
    )
}
