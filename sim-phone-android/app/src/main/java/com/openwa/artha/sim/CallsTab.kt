package com.openwa.artha.sim

import android.Manifest.permission.READ_CALL_LOG
import android.provider.CallLog.Calls as Log
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.concurrent.thread

fun MainActivity.callsState(): String {
    val rows = typed.calls
    return "${CallHistory.allowed(this)} ${typed.callsFilter} ${rows?.size} ${rows?.firstOrNull()?.id} ${Link.store.isPaired}"
}

/** Reads the phone's call history again for the chosen filter, off the main thread. */
fun MainActivity.loadCalls() {
    if (!CallHistory.allowed(this)) {
        typed.calls = null
        return
    }
    val filter = typed.callsFilter
    thread {
        val rows = CallHistory.newest(this, CallHistory.FILTERS[filter])
        runOnUiThread {
            if (filter != typed.callsFilter) return@runOnUiThread
            typed.calls = rows
            show()
        }
    }
}

/** The phone's call history, newest first. A tap fills the number in on the Phone tab. */
fun LinearLayout.callsTab(screen: MainActivity) {
    val typed = screen.typed
    heading(screen.getString(R.string.calls_title), screen.getString(R.string.refresh)) { screen.loadCalls() }
    if (!CallHistory.allowed(screen)) {
        banner(screen.getString(R.string.calls_allow), screen.getString(R.string.calls_why), screen.getString(R.string.allow)) { screen.ask(READ_CALL_LOG) }
        return
    }
    if (Link.store.isPaired) note(screen.getString(R.string.calls_in_artha), 13f)
    gap(6)
    val labels = listOf(R.string.filter_all, R.string.filter_in, R.string.filter_out, R.string.filter_missed).map(screen::getString)
    scrollChips(labels, typed.callsFilter) {
        typed.callsFilter = it
        typed.calls = null
        screen.loadCalls()
        screen.show()
    }
    val rows = typed.calls ?: return run { empty(screen.getString(R.string.loading)) }
    if (rows.isEmpty()) return run { empty(screen.getString(R.string.no_calls)) }
    val twoSims = screen.simChoices().isNotEmpty()
    val slots = if (twoSims) Sims.accounts(screen).associate { it.id to Sims.slotOf(screen, it) } else emptyMap()
    card {
        setPadding(0, context.dp(4), 0, context.dp(4))
        rows.forEachIndexed { i, row ->
            if (i > 0) addView(View(context).apply { setBackgroundColor(Look.LINE) }, LinearLayout.LayoutParams(MATCH_PARENT, 1))
            addView(callRow(screen, row, slots[row.accountId]))
        }
    }
}

private fun callRow(screen: MainActivity, row: CallHistory.Row, slot: Int?): LinearLayout {
    val (mark, color, kind) = when (row.type) {
        Log.INCOMING_TYPE -> Triple("↙", Look.GREEN, R.string.filter_in)
        Log.OUTGOING_TYPE -> Triple("↗", Look.NAVY, R.string.filter_out)
        Log.REJECTED_TYPE -> Triple("⊘", Look.RED, R.string.rejected)
        else -> Triple("↙", Look.RED, R.string.filter_missed)
    }
    val soft = when (color) {
        Look.GREEN -> Look.GREEN_SOFT
        Look.RED -> Look.RED_SOFT
        else -> Look.NAVY_SOFT
    }
    val line = LinearLayout(screen)
    line.gravity = Gravity.CENTER_VERTICAL
    line.setPadding(screen.dp(14), screen.dp(10), screen.dp(6), screen.dp(10))
    line.background = screen.pressable(0x00000000, 0)
    line.isClickable = true
    line.setOnClickListener {
        screen.typed.dial = row.number
        screen.go(Tab.PHONE)
    }
    val sign = TextView(screen)
    sign.text = mark
    sign.textSize = 22f
    sign.setTypeface(sign.typeface, android.graphics.Typeface.BOLD)
    sign.gravity = Gravity.CENTER
    sign.setTextColor(color)
    sign.background = screen.rounded(soft, 20)
    sign.contentDescription = screen.getString(kind)
    line.addView(sign, LinearLayout.LayoutParams(screen.dp(40), screen.dp(40)).apply { marginEnd = screen.dp(12) })
    val words = LinearLayout(screen)
    words.orientation = LinearLayout.VERTICAL
    words.title(row.name ?: row.number.ifEmpty { screen.getString(R.string.hidden_number) }, 16f, if (row.type == Log.MISSED_TYPE) Look.RED else Look.TEXT)
    val when_ = DateUtils.getRelativeTimeSpanString(row.at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
    val parts = listOfNotNull(
        screen.getString(kind),
        slot?.let { screen.getString(R.string.sim_n, it + 1) },
        when_,
        row.seconds.takeIf { it > 0 }?.let { "%d:%02d".format(it / 60, it % 60) },
    )
    words.note(parts.joinToString(" · "), 13f)
    line.addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    if (row.number.isNotEmpty()) {
        val dial = android.widget.ImageView(screen)
        dial.setImageResource(R.drawable.ic_call)
        dial.imageTintList = android.content.res.ColorStateList.valueOf(Look.GREEN)
        dial.setPadding(screen.dp(12), screen.dp(12), screen.dp(12), screen.dp(12))
        dial.background = screen.pressable(0x00000000, 24)
        dial.contentDescription = screen.getString(R.string.call) + " " + (row.name ?: row.number)
        dial.setOnClickListener { screen.call(row.number) }
        line.addView(dial, LinearLayout.LayoutParams(screen.dp(48), screen.dp(48)))
    }
    return line
}
