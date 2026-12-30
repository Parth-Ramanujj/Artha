package com.openwa.artha.sim

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.widget.Toast
import android.telecom.Call
import android.telecom.CallAudioState
import android.text.InputType
import android.text.TextUtils
import android.text.format.DateUtils
import android.widget.LinearLayout

/** The call screen: Android shows none of its own once this app is the phone app. */
@Suppress("DEPRECATION") // see Calls
class InCallActivity : Activity() {
    // While the note after a call is typed, a redraw would close the keyboard.
    private val refresh = { if (!noting) show() }
    private var showKeys = false
    private var noting = false
    private var noteReply: String? = null
    private var noteText = ""

    /** Turns the screen off at the ear, so a cheek presses nothing. */
    private val nearEar by lazy {
        getSystemService(PowerManager::class.java)
            .takeIf { it.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK) }
            ?.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "artha:ear")
    }

    override fun onStart() {
        super.onStart()
        Calls.watchers.add(refresh)
        Link.watchers.add(refresh)
        noting = false
        show()
    }

    override fun onStop() {
        Calls.watchers.remove(refresh)
        Link.watchers.remove(refresh)
        listen(false)
        super.onStop()
    }

    private fun listen(atEar: Boolean) {
        val lock = nearEar ?: return
        if (atEar && !lock.isHeld) lock.acquire(2 * 60 * 60_000L)
        if (!atEar && lock.isHeld) lock.release()
    }

    private fun show() {
        if (Calls.live.isEmpty()) {
            val done = Calls.toNote ?: return finish()
            return noteScreen(done)
        }
        val audio = Calls.audio
        listen(Calls.live.any { it.call.state != Call.STATE_RINGING } && audio?.route == CallAudioState.ROUTE_EARPIECE)
        screen {
            // The newest call on top: a second one coming in is what needs an answer.
            Calls.shown.reversed().forEach { entry ->
                val brief = if (entry.isJoined) null else Link.briefFor(entry.number)
                gap(24)
                title(brief?.name ?: nameOf(context, entry), 30f).gravity = android.view.Gravity.CENTER_HORIZONTAL
                if (brief?.name != null) note(entry.number, 16f).gravity = android.view.Gravity.CENTER_HORIZONTAL
                note(getString(stateText(entry)), 17f).gravity = android.view.Gravity.CENTER_HORIZONTAL
                if (entry.sound != null) note(getString(R.string.artha_talks), 15f, Look.GREEN).gravity = android.view.Gravity.CENTER_HORIZONTAL
                gap(16)
                // Before answering, what was said last time comes first; during the call, the call's buttons do.
                val beforeTalk = entry.call.state == Call.STATE_RINGING || entry.call.state == Call.STATE_DIALING
                if (beforeTalk) briefCard(entry, brief)
                buttons(entry, audio)
                if (!beforeTalk) { gap(16); briefCard(entry, brief) }
            }
        }
    }

    /** The last talk with this number, its summary and what to talk about now. */
    private fun LinearLayout.briefCard(entry: LiveCall, brief: Link.Brief?) {
        if (entry.isJoined || entry.number.isEmpty() || entry.sound != null) return
        if (brief == null) {
            if (Link.knowsNothing(entry.number)) note(getString(R.string.brief_new), 14f).gravity = android.view.Gravity.CENTER_HORIZONTAL
            return
        }
        card {
            val ago = DateUtils.getRelativeTimeSpanString(brief.lastAt, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
            val who = getString(if (brief.byAi) R.string.brief_by_ai else R.string.brief_by_you)
            note(getString(R.string.brief_last, ago) + " · " + who, 13f)
            val level = listOfNotNull(
                when (brief.temperature) {
                    "hot" -> getString(R.string.temp_hot)
                    "warm" -> getString(R.string.temp_warm)
                    "cold" -> getString(R.string.temp_cold)
                    else -> null
                },
                brief.score?.let { getString(R.string.ai_score, it) },
            )
            if (level.isNotEmpty()) {
                val color = when (brief.temperature) { "hot" -> Look.RED; "warm" -> Look.AMBER; else -> Look.MUTED }
                title(level.joinToString(" · "), 15f, color)
            }
            val said = brief.last ?: brief.reply?.let { replyLabel(it) }
            said?.let {
                gap(6)
                note(it, 15f, Look.TEXT).apply { maxLines = 5; ellipsize = TextUtils.TruncateAt.END }
            }
            brief.callbackTime?.let { gap(4); note(getString(R.string.ai_callback, it), 14f) }
            brief.nextStep?.let { next ->
                gap(10)
                card(Look.GREEN_SOFT, Look.GREEN_SOFT) {
                    title(getString(R.string.brief_next), 14f, Look.GREEN)
                    gap(2)
                    note(next, 15f, Look.TEXT)
                }
            }
        }
    }

    private fun replyLabel(reply: String): String? = when (reply) {
        "interested" -> getString(R.string.reply_interested)
        "callback" -> getString(R.string.reply_callback)
        "not_interested" -> getString(R.string.reply_not_interested)
        "wrong_number" -> getString(R.string.reply_wrong)
        "do_not_call" -> getString(R.string.reply_do_not_call)
        else -> null
    }

    /** After a call the person talked on themselves: how it went, so the next call with this number shows it. */
    private fun noteScreen(entry: LiveCall) {
        listen(false)
        noting = true
        screen {
            gap(16)
            title(getString(R.string.note_title), 24f)
            note(Link.briefFor(entry.number)?.name?.let { "$it · ${entry.number}" } ?: entry.number, 15f)
            gap(16)
            val replies = listOf("interested", "callback", "not_interested", "wrong_number")
            val chosen = replies.indexOf(noteReply)
            val pick = { i: Int -> noteReply = replies[i]; noting = false; show() }
            chips(replies.take(2).map { replyLabel(it)!! }, chosen) { pick(it) }
            chips(replies.drop(2).map { replyLabel(it)!! }, if (chosen >= 2) chosen - 2 else -1) { pick(it + 2) }
            input(
                getString(R.string.note_hint),
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE,
                noteText,
                lines = 3,
                max = 1000,
            ) { noteText = it }
            note(getString(R.string.note_why), 13f)
            gap(12)
            action(getString(R.string.note_save)) {
                Link.sendCallNote(entry.id, noteReply ?: return@action, noteText)
                Toast.makeText(context, R.string.note_saved, Toast.LENGTH_SHORT).show()
                closeNote()
            }.apply {
                isEnabled = noteReply != null
                alpha = if (isEnabled) 1f else 0.4f
            }
            action(getString(R.string.note_skip), Kind.FLAT) { closeNote() }
        }
    }

    private fun closeNote() {
        Calls.toNote = null
        noteReply = null
        noteText = ""
        noting = false
        finish()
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
