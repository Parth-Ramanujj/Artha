@file:Suppress("DEPRECATION") // Call.getState: Call.Details.getState needs Android 12

package com.openwa.artha.sim

import android.app.AlertDialog
import android.graphics.Typeface
import android.net.Uri
import android.text.InputType
import android.widget.LinearLayout
import android.widget.TextView
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

fun MainActivity.linkState(): String {
    val call = Calls.shown.firstOrNull()
    return "${Link.store.isPaired} ${Link.isOnline} ${Link.voiceReady} ${Link.wasRemoved} ${steps().map { it.done }} " +
        "${typed.pairWithKey} ${typed.pairing} ${typed.guideOpen} ${Shizu.ready()} ${BridgeLog.lines.all.firstOrNull()} ${call?.id} ${call?.call?.state}"
}

/** Pairing, the connection, the current call, what is still to be allowed, and the live activity. */
fun LinearLayout.linkTab(screen: MainActivity) {
    if (screen.typed.guideOpen) {
        guide(screen)
        return
    }
    action(screen.getString(R.string.guide_open), Kind.FLAT) {
        screen.typed.guideOpen = true
        screen.show()
    }
    if (Link.store.isPaired) paired(screen) else pairing(screen)
    activity(screen)
}

/** The full setup walkthrough: connect, allow calls/SMS, turn on AI call sound, keep it running, fix Offline. */
private fun LinearLayout.guide(screen: MainActivity) {
    heading(screen.getString(R.string.guide_title), screen.getString(R.string.guide_close)) {
        screen.typed.guideOpen = false
        screen.show()
    }
    guideStep(screen, R.string.guide_connect, R.string.guide_connect_body)
    guideStep(screen, R.string.guide_allow, R.string.guide_allow_body)
    guideStep(screen, R.string.guide_sound, R.string.guide_sound_body)
    guideStep(screen, R.string.guide_running, R.string.guide_running_body)
    guideStep(screen, R.string.guide_offline, R.string.guide_offline_body)
}

private fun LinearLayout.guideStep(screen: MainActivity, title: Int, body: Int) {
    card {
        title(screen.getString(title), 16f)
        gap(6)
        note(screen.getString(body), 14f)
    }
}

private fun LinearLayout.pairing(screen: MainActivity) {
    val typed = screen.typed
    card {
        title(screen.getString(R.string.pair_title))
        gap(6)
        if (Link.wasRemoved) note(screen.getString(R.string.removed), 14f, Look.RED)
        note(screen.getString(if (typed.pairWithKey) R.string.pair_help_key else R.string.pair_help), 14f)
        gap(12)
        chips(listOf(screen.getString(R.string.with_key), screen.getString(R.string.with_code)), if (typed.pairWithKey) 0 else 1) {
            typed.pairWithKey = it == 0
            screen.show()
        }
        input(screen.getString(R.string.server), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI, typed.server, label = true) {
            typed.server = it
        }
        if (typed.pairWithKey) {
            input(
                screen.getString(R.string.api_key),
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS,
                typed.apiKey,
                max = 200,
                label = true,
            ) { typed.apiKey = it }
        } else {
            input(
                screen.getString(R.string.code),
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS,
                typed.code,
                max = 20,
                label = true,
            ) { typed.code = it }
        }
        input(screen.getString(R.string.phone_name), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS, typed.phoneName, max = 60, label = true) {
            typed.phoneName = it
        }
        val label = if (typed.pairing) R.string.pairing else if (typed.pairWithKey) R.string.log_in else R.string.pair
        action(screen.getString(label)) { pair(screen) }.isEnabled = !typed.pairing
        if (!typed.pairWithKey) action(screen.getString(R.string.scan), Kind.FLAT) { scan(screen) }
    }
}

private fun pair(screen: MainActivity) {
    val typed = screen.typed
    val address = cleanServer(typed.server, BuildConfig.DEBUG) ?: return screen.toast(screen.getString(R.string.need_https))
    val secret = if (typed.pairWithKey) typed.apiKey.trim() else typed.code.trim().take(20)
    if (secret.isEmpty()) return screen.toast(screen.getString(if (typed.pairWithKey) R.string.api_key else R.string.code))
    val name = typed.phoneName.trim().take(60).ifEmpty { android.os.Build.MODEL }
    typed.pairing = true
    screen.show()
    val done = { error: String? ->
        typed.pairing = false
        typed.apiKey = "" // never kept, also not on the screen
        if (error != null) screen.toast(error) else screen.go(Tab.PHONE)
        screen.show(force = true)
    }
    if (typed.pairWithKey) Link.login(address, secret, name, done) else Link.pair(address, secret, name, done)
}

private fun scan(screen: MainActivity) {
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(screen, options).startScan()
        .addOnSuccessListener { found ->
            val link = found.rawValue?.let(PairLink::parse) ?: return@addOnSuccessListener screen.toast(screen.getString(R.string.not_a_code))
            screen.typed.server = link.server
            screen.typed.code = link.code
            screen.show(force = true)
        }
        .addOnFailureListener { screen.toast(screen.getString(R.string.no_scanner)) }
}

private fun LinearLayout.paired(screen: MainActivity) {
    val host = Uri.parse(Link.store.server).host.orEmpty()
    card {
        val color = if (Link.isOnline) Look.GREEN else Look.AMBER
        row {
            gravity = android.view.Gravity.CENTER_VERTICAL
            dot(color)
            title(screen.getString(if (Link.isOnline) R.string.online else R.string.connecting, host), 18f, color)
        }
        if (Link.isOnline) {
            gap(6)
            val voice = when {
                Link.voiceReady -> R.string.voice_ready
                HelperStart.isSetUp(screen) -> R.string.voice_waits
                else -> R.string.voice_off
            }
            note(screen.getString(voice), 14f)
            if (!Link.voiceReady && !HelperStart.isSetUp(screen) && Shizu.installed(screen)) {
                gap(6)
                action(screen.getString(R.string.voice_use_shizuku), Kind.FLAT) {
                    Shizu.ask { ok ->
                        if (ok) HelperStart.again()
                        screen.show()
                    }
                }
            }
        }
    }
    card {
        note(screen.getString(R.string.current_call), 13f)
        val call = Calls.shown.firstOrNull()
        val text = if (call == null) {
            screen.getString(R.string.idle)
        } else {
            val state = when (call.call.state) {
                android.telecom.Call.STATE_DIALING -> R.string.state_dialing
                android.telecom.Call.STATE_RINGING -> R.string.state_ringing
                android.telecom.Call.STATE_ACTIVE -> R.string.state_active
                android.telecom.Call.STATE_HOLDING -> R.string.state_holding
                else -> R.string.state_other
            }
            screen.getString(state) + " · " + call.number.ifEmpty { screen.getString(R.string.hidden_number) }
        }
        title(text, 17f)
    }
    val steps = screen.steps()
    if (steps.any { !it.done }) {
        card(Look.AMBER_BG, Look.AMBER_LINE) {
            title(screen.getString(R.string.steps), 18f, Look.AMBER_TEXT)
            for (step in steps) {
                gap(14)
                askRow(screen.getString(step.title), screen.getString(step.why), screen.getString(R.string.allow), step.done) { step.ask() }
            }
            gap(14)
            note(screen.getString(R.string.blocked_help), 13f, Look.AMBER_TEXT)
            action(screen.getString(R.string.app_settings), Kind.FLAT) { screen.openSettings() }
        }
    }
    row {
        action(screen.getString(R.string.sync_now), Kind.FLAT) {
            Link.reconnect()
            Link.sayHello()
            Link.syncHistorySoon(0)
            BridgeLog.add(screen.getString(R.string.log_synced))
        }
        action(screen.getString(R.string.unpair), Kind.FLAT) {
            AlertDialog.Builder(screen)
                .setMessage(R.string.unpair_sure)
                .setPositiveButton(R.string.unpair) { _, _ ->
                    Link.unpair()
                    screen.show(force = true)
                }
                .setNegativeButton(R.string.cancel, null)
                .show()
        }.setTextColor(Look.RED)
    }
    gap(8)
}

private fun LinearLayout.activity(screen: MainActivity) {
    heading(screen.getString(R.string.activity), screen.getString(R.string.clear)) { BridgeLog.clear() }
    val lines = BridgeLog.lines.all
    card(Look.NAVY, Look.NAVY) {
        val view = TextView(context)
        view.text = if (lines.isEmpty()) screen.getString(R.string.no_activity) else lines.joinToString("\n")
        view.typeface = Typeface.MONOSPACE
        view.textSize = 13f
        view.setTextColor(Look.LINE)
        view.minLines = 6
        addView(view)
    }
}
