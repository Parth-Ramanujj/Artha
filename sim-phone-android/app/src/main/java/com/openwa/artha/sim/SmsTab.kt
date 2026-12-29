package com.openwa.artha.sim

import android.Manifest.permission.READ_PHONE_STATE
import android.Manifest.permission.SEND_SMS
import android.telephony.SmsManager
import android.text.InputType
import android.text.format.DateUtils
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.LinearLayout
import java.util.UUID

fun MainActivity.smsState(): String {
    val items = Link.store.sentSms.items
    return "${Access.canSendSms(this)} ${typed.smsFilter} ${simChoices().size} ${Link.store.chosenSim} " +
        items.joinToString(",") { it.id.takeLast(6) + it.status }.hashCode()
}

private val NUMBER = Regex("^\\+?[0-9 ()-]{3,20}$")

/** How many SMS a text takes: Android's own count, which knows Gujarati and Hindi letters take more room. */
@Suppress("DEPRECATION") // getDefault: its successor needs Android 12
private fun parts(context: android.content.Context, text: String): Int {
    if (text.isEmpty()) return 1
    val manager = if (android.os.Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else SmsManager.getDefault()
    return runCatching { manager.divideMessage(text).size }.getOrDefault(1)
}

/** Sends an SMS from this phone, and lists what Artha sent. Received SMS are never read. */
fun LinearLayout.smsTab(screen: MainActivity) {
    val typed = screen.typed
    heading(screen.getString(R.string.sms_title))
    if (!Access.canSendSms(screen)) {
        card(Look.AMBER_BG, Look.AMBER_LINE) {
            note(screen.getString(R.string.step_sms_why), 15f, Look.AMBER_TEXT)
            gap(10)
            action(screen.getString(R.string.allow), Kind.DARK) { screen.ask(SEND_SMS, READ_PHONE_STATE) }
        }
    }
    card {
        input(screen.getString(R.string.sms_to), InputType.TYPE_CLASS_PHONE, typed.smsNumber, max = 20) { typed.smsNumber = it }
        val sims = screen.simChoices()
        if (sims.isNotEmpty()) {
            chips(sims.map { screen.getString(R.string.sim_n, it.slot + 1) }, sims.indexOfFirst { it.slot == Link.store.chosenSim }) {
                Link.store.chosenSim = sims[it].slot
                screen.show()
            }
        }
        lateinit var count: android.widget.TextView
        input(screen.getString(R.string.sms_text), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, typed.smsText, lines = 4, max = 1000) {
            typed.smsText = it
            count.text = screen.getString(R.string.sms_count, it.length, parts(screen, it))
        }
        row {
            gravity = android.view.Gravity.CENTER_VERTICAL
            count = android.widget.TextView(context).apply {
                text = screen.getString(R.string.sms_count, typed.smsText.length, parts(screen, typed.smsText))
                setTextColor(Look.MUTED)
                textSize = 14f
            }
            addView(count, LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            action(screen.getString(R.string.send), Kind.PRIMARY, 0f) { send(screen) }.apply {
                layoutParams.width = android.view.ViewGroup.LayoutParams.WRAP_CONTENT
                setPadding(context.dp(28), 0, context.dp(28), 0)
            }
        }
    }

    heading(screen.getString(R.string.sms_log))
    note(screen.getString(R.string.sms_inbox_not_read), 13f)
    gap(6)
    val labels = listOf(R.string.filter_all, R.string.filter_sent, R.string.filter_failed).map(screen::getString)
    chips(labels, typed.smsFilter) {
        typed.smsFilter = it
        screen.show()
    }
    val items = Link.store.sentSms.items.filter {
        when (typed.smsFilter) {
            1 -> it.status != "failed"
            2 -> it.status == "failed"
            else -> true
        }
    }
    if (items.isEmpty()) return run { note(screen.getString(R.string.no_sms)) }
    card {
        setPadding(context.dp(16), context.dp(4), context.dp(16), context.dp(4))
        items.forEachIndexed { i, item ->
            if (i > 0) addView(View(context).apply { setBackgroundColor(Look.LINE) }, LinearLayout.LayoutParams(MATCH_PARENT, 1))
            gap(10)
            title(item.number, 16f)
            note(item.text, 14f, Look.TEXT).maxLines = 2
            val status = when (item.status) {
                "delivered" -> R.string.sms_delivered
                "sent" -> R.string.sms_sent
                "failed" -> R.string.sms_failed
                else -> R.string.sms_sending
            }
            val parts = listOfNotNull(
                screen.getString(status),
                DateUtils.getRelativeTimeSpanString(item.at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS),
                screen.getString(R.string.from_dashboard).takeIf { item.fromDashboard },
            )
            note(parts.joinToString(" · "), 13f, if (item.status == "failed") Look.RED else Look.MUTED)
            gap(10)
        }
    }
}

private fun send(screen: MainActivity) {
    val typed = screen.typed
    val number = typed.smsNumber.trim()
    if (!NUMBER.matches(number)) return screen.toast(screen.getString(R.string.sms_bad_number))
    if (typed.smsText.isBlank()) return screen.toast(screen.getString(R.string.sms_empty))
    if (!Access.canSendSms(screen)) return screen.ask(SEND_SMS, READ_PHONE_STATE)
    val slot = Link.store.chosenSim.takeIf { it >= 0 && screen.simChoices().isNotEmpty() }
    val error = runCatching { Sms.send(screen, Sms.OWN + UUID.randomUUID(), number, typed.smsText, slot, fromDashboard = false) }
        .getOrElse { it.javaClass.simpleName }
    if (error != null) return screen.toast(error)
    typed.smsText = ""
    screen.show(force = true)
}
