package com.openwa.artha.sim

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.telecom.Call
import android.telecom.CallAudioState
import android.widget.LinearLayout

/** The call screen: Android shows none of its own once this app is the phone app. */
@Suppress("DEPRECATION") // see Calls
class InCallActivity : Activity() {
    private val refresh = { show() }
    private var showKeys = false

    /** Turns the screen off at the ear, so a cheek presses nothing. */
    private val nearEar by lazy {
        getSystemService(PowerManager::class.java)
            .takeIf { it.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK) }
            ?.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "artha:ear")
    }

    override fun onStart() {
        super.onStart()
        Calls.watchers.add(refresh)
        show()
    }

    override fun onStop() {
        Calls.watchers.remove(refresh)
        listen(false)
        super.onStop()
    }

    private fun listen(atEar: Boolean) {
        val lock = nearEar ?: return
        if (atEar && !lock.isHeld) lock.acquire(2 * 60 * 60_000L)
        if (!atEar && lock.isHeld) lock.release()
    }

    private fun show() {
        if (Calls.live.isEmpty()) return finish()
        val audio = Calls.audio
        listen(Calls.live.any { it.call.state != Call.STATE_RINGING } && audio?.route == CallAudioState.ROUTE_EARPIECE)
        screen {
            // The newest call on top: a second one coming in is what needs an answer.
            Calls.shown.reversed().forEach { entry ->
                gap(28)
                text(nameOf(context, entry), 30f, center = true)
                text(getString(stateText(entry)), 17f, center = true)
                if (entry.sound != null) text(getString(R.string.artha_talks), 15f, center = true)
                gap(20)
                buttons(entry, audio)
            }
        }
    }

    private fun LinearLayout.buttons(entry: LiveCall, audio: CallAudioState?) {
        val call = entry.call
        fun act(action: String, value: String = "") = { Calls.act(entry.id, action, value); Unit }
        when (call.state) {
            Call.STATE_RINGING -> row {
                button(getString(R.string.reject)) { act("reject")() }.red()
                button(getString(R.string.answer)) { act("answer")() }.green()
            }
            Call.STATE_SELECT_PHONE_ACCOUNT -> {
                text(getString(R.string.choose_sim), center = true)
                Sims.accounts(context).forEach { account ->
                    button(Sims.label(context, account)) { call.phoneAccountSelected(account, false) }
                }
                button(getString(R.string.end)) { act("end")() }.red()
            }
            else -> {
                if (call.state == Call.STATE_ACTIVE || call.state == Call.STATE_HOLDING) {
                    val held = call.state == Call.STATE_HOLDING
                    val muted = audio?.isMuted == true
                    val loud = audio?.route == CallAudioState.ROUTE_SPEAKER
                    row {
                        toggle(R.string.mute, muted, act(if (muted) "unmute" else "mute"))
                        toggle(R.string.speaker, loud) {
                            if (loud) Calls.service?.setAudioRoute(CallAudioState.ROUTE_WIRED_OR_EARPIECE) else act("route", "speaker")()
                        }
                        toggle(R.string.hold, held, act(if (held) "unhold" else "hold"))
                    }
                    toggle(R.string.open_dialer, showKeys) { showKeys = !showKeys; show() }
                    if (showKeys) keypad { Calls.press(call, it.toString()) }
                    if (entry.canJoin) {
                        button(getString(R.string.join_calls)) { act("join")() }.green()
                    } else if (Calls.shown.size == 1) {
                        button(getString(R.string.add_call)) { startActivity(Intent(context, DialActivity::class.java)) }
                    }
                    gap()
                }
                button(getString(R.string.end)) { act("end")() }.red()
            }
        }
    }

    private fun LinearLayout.toggle(label: Int, on: Boolean, onClick: () -> Unit) {
        val view = button((if (on) "✓ " else "") + getString(label)) { onClick() }
        view.isSelected = on
    }

    companion object {
        fun intent(context: Context): Intent =
            Intent(context, InCallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        fun nameOf(context: Context, entry: LiveCall): String = when {
            entry.isJoined -> context.getString(R.string.joined_calls)
            else -> entry.number.ifEmpty { context.getString(R.string.hidden_number) }
        }

        fun stateText(entry: LiveCall): Int = when (entry.call.state) {
            Call.STATE_RINGING -> R.string.state_ringing
            Call.STATE_DIALING -> R.string.state_dialing
            Call.STATE_ACTIVE -> R.string.state_active
            Call.STATE_HOLDING -> R.string.state_holding
            else -> R.string.state_other
        }
    }
}
