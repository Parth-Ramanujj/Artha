package com.openwa.artha.sim

import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Typeface
import android.text.InputType
import android.text.TextUtils
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView

fun MainActivity.aiState() =
    "${Link.store.isPaired} ${Link.isOnline} ${Access.canControlCalls(this)} ${Link.voiceReady} ${Link.agents.joinToString { it.id + it.name }} ${typed.aiAgent} ${typed.aiBusy} ${typed.aiResult} " +
        "${typed.aiView} ${typed.aiOpen} ${Link.aiCalls?.hashCode()} ${typed.aiOpen?.let { Link.aiTalk[it]?.size }}"
/**
 * The AI calls on this phone: each with its summary, lead score and the next follow-up the AI wrote, and a page per
 * call with the whole conversation. A second view starts a new AI call.
 */
fun LinearLayout.aiTab(screen: MainActivity) {
    val typed = screen.typed
    val open = typed.aiOpen?.let { id -> Link.aiCalls?.find { it.id == id } }
    if (open != null) return aiCallPage(screen, open)
    heading(screen.getString(R.string.ai_title))
    if (!Link.store.isPaired || !Link.isOnline) {
        card {
            note(screen.getString(if (Link.store.isPaired) R.string.not_connected else R.string.pair_first), 15f, Look.TEXT)
            gap(10)
            action(screen.getString(R.string.tab_link), Kind.DARK) { screen.go(Tab.LINK) }
        }
        return
    }
    val ready = setupProblems(screen)
    val agents = Link.agents
    if (agents.isEmpty()) {
        card { note(screen.getString(R.string.ai_no_agents), 15f, Look.TEXT) }
        return
    }
    chips(listOf(screen.getString(R.string.ai_view_calls), screen.getString(R.string.ai_view_new)), typed.aiView) {
        typed.aiView = it
        if (it == 0) Link.askAiCalls()
        screen.show()
    }
    gap(12)
    if (typed.aiView == 0) return aiCallList(screen)
    note(screen.getString(R.string.ai_help), 14f)
    gap(12)
    val agent = agents.find { it.id == typed.aiAgent } ?: agents.first()
    typed.aiAgent = agent.id
    scrollChips(agents.map { it.name }, agents.indexOf(agent)) {
        typed.aiAgent = agents[it].id
        screen.show()
    }
    val language = when (agent.language) {
        "gu-IN" -> screen.getString(R.string.lang_gu)
        "hi-IN" -> screen.getString(R.string.lang_hi)
        else -> agent.language
    }
    note(screen.getString(R.string.ai_language, language), 13f)
    gap(10)
    card {
        input(screen.getString(R.string.enter_number), InputType.TYPE_CLASS_PHONE, typed.aiNumber, max = 20) { typed.aiNumber = it }
        input(screen.getString(R.string.ai_name), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS, typed.aiName, max = 120) {
            typed.aiName = it
        }
        val greeting = screen.getString(R.string.ai_greeting) + agent.greeting.takeIf { it.isNotBlank() }?.let { ": ${it.take(80)}…" }.orEmpty()
        input(greeting, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, typed.aiGreeting, lines = 2, max = 300) {
            typed.aiGreeting = it
        }
        input(screen.getString(R.string.ai_briefing), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, typed.aiBriefing, lines = 4, max = 1000) {
            typed.aiBriefing = it
        }
        action(screen.getString(if (typed.aiBusy) R.string.ai_starting else R.string.ai_start)) { start(screen) }.isEnabled = !typed.aiBusy && ready
        if (!ready) note(screen.getString(R.string.ai_fix_first), 14f, Look.RED)
        typed.aiResult?.let { note(it, 14f, if (typed.aiFailed) Look.RED else Look.GREEN) }
        action(screen.getString(R.string.ai_call_myself), Kind.FLAT) { screen.call(typed.aiNumber) }
    }
}

/** Shows what stops an AI call on this phone, each with its fix. True when nothing does. */
private fun LinearLayout.setupProblems(screen: MainActivity): Boolean {
    var ready = true
    if (!Access.canControlCalls(screen)) {
        ready = false
        banner(screen.getString(R.string.make_phone_app), screen.getString(R.string.ai_needs_phone_app), screen.getString(R.string.allow)) {
            screen.askPhoneApp()
        }
    }
    if (!Link.voiceReady) {
        ready = false
        val why = screen.getString(if (HelperStart.isSetUp(screen)) R.string.voice_waits else R.string.voice_off)
        banner(screen.getString(R.string.ai_needs_helper), why, screen.getString(R.string.tab_link)) { screen.go(Tab.LINK) }
    }
    if (!ready) gap(12)
    return ready
}

private fun start(screen: MainActivity) {
    val typed = screen.typed
    val agent = typed.aiAgent ?: return
    if (typed.aiNumber.isBlank()) return screen.toast(screen.getString(R.string.sms_bad_number))
    typed.aiBusy = true
    typed.aiResult = null
    screen.show()
    Link.startAiCall(agent, typed.aiNumber.trim(), typed.aiName, typed.aiGreeting, typed.aiBriefing) { error ->
        typed.aiBusy = false
        typed.aiFailed = error != null
        typed.aiResult = error ?: screen.getString(R.string.ai_queued)
        if (error == null) {
            typed.aiNumber = ""
            typed.aiName = ""
        }
        screen.show(force = true)
    }
}

// ── the list ──

private fun LinearLayout.aiCallList(screen: MainActivity) {
    val calls = Link.aiCalls ?: return empty(screen.getString(R.string.ai_calls_loading)).let {}
    if (calls.isEmpty()) return empty(screen.getString(R.string.ai_calls_empty)).let {}
    val hot = calls.count { it.temperature == "hot" }
    val leads = calls.count { it.lead }
    note(screen.getString(R.string.ai_calls_count, calls.size, leads, hot), 13f)
    gap(8)
    card {
        setPadding(0, context.dp(4), 0, context.dp(4))
        calls.forEachIndexed { i, call ->
            if (i > 0) addView(View(context).apply { setBackgroundColor(Look.LINE) }, LinearLayout.LayoutParams(MATCH_PARENT, 1))
            addView(aiCallRow(screen, call))
        }
    }
}

private fun aiCallRow(screen: MainActivity, call: Link.AiCallItem): LinearLayout {
    val line = LinearLayout(screen)
    line.gravity = Gravity.TOP
    line.setPadding(screen.dp(14), screen.dp(12), screen.dp(14), screen.dp(12))
    line.background = screen.pressable(0x00000000, 0)
    line.isClickable = true
    line.setOnClickListener { screen.openAiCall(call.id) }
    line.addView(scoreBadge(screen, call), LinearLayout.LayoutParams(screen.dp(44), screen.dp(44)).apply { marginEnd = screen.dp(12) })
    val words = LinearLayout(screen)
    words.orientation = LinearLayout.VERTICAL
    words.title(call.name ?: call.number, 16f)
    words.note(facts(screen, call).joinToString(" · "), 13f)
    val summary = call.summary ?: screen.getString(if (isOver(call)) R.string.ai_writing else R.string.ai_status_active)
    words.note(summary, 14f, Look.TEXT).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, screen.dp(4), 0, 0)
    }
    call.nextStep?.let { next ->
        words.note("➜ $next", 13f, Look.GREEN).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, screen.dp(4), 0, 0)
        }
    }
    line.addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    return line
}

/** The score in a circle coloured by how warm the lead is; a dash before the AI scored it. */
private fun scoreBadge(screen: MainActivity, call: Link.AiCallItem): TextView = TextView(screen).apply {
    val (color, soft) = tempColors(call.temperature)
    text = call.score?.toString() ?: "–"
    textSize = 16f
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setTextColor(color)
    background = screen.rounded(soft, 22)
    contentDescription = call.score?.let { screen.getString(R.string.ai_score, it) } ?: screen.getString(R.string.ai_not_scored)
}

private fun tempColors(temperature: String?) = when (temperature) {
    "hot" -> Look.RED to Look.RED_SOFT
    "warm" -> Look.AMBER to Look.AMBER_BG
    "cold" -> Look.MUTED to Look.NAVY_SOFT
    else -> Look.MUTED to Look.NAVY_SOFT
}

private fun tempLabel(screen: MainActivity, temperature: String?) = when (temperature) {
    "hot" -> screen.getString(R.string.temp_hot)
    "warm" -> screen.getString(R.string.temp_warm)
    "cold" -> screen.getString(R.string.temp_cold)
    else -> null
}

private fun isOver(call: Link.AiCallItem) = call.status !in setOf("queued", "dialing", "ringing", "in_progress")

private fun facts(screen: MainActivity, call: Link.AiCallItem) = listOfNotNull(
    screen.getString(if (call.incoming) R.string.ai_incoming else R.string.ai_outgoing),
    DateUtils.getRelativeTimeSpanString(call.at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS),
    call.seconds.takeIf { it > 0 }?.let { "%d:%02d".format(it / 60, it % 60) },
    if (isOver(call) && call.status != "completed") screen.getString(R.string.ai_status_missed) else null,
    tempLabel(screen, call.temperature),
)

// ── one call ──

private fun LinearLayout.aiCallPage(screen: MainActivity, call: Link.AiCallItem) {
    heading(call.name ?: call.number, screen.getString(R.string.ai_back)) { screen.openAiCall(null) }
    note(facts(screen, call).joinToString(" · "), 13f)
    gap(12)

    // How positive the person is.
    card {
        val row = LinearLayout(context)
        row.gravity = Gravity.CENTER_VERTICAL
        row.addView(scoreBadge(screen, call), LinearLayout.LayoutParams(context.dp(52), context.dp(52)).apply { marginEnd = context.dp(14) })
        val words = LinearLayout(context)
        words.orientation = LinearLayout.VERTICAL
        words.title(tempLabel(screen, call.temperature) ?: screen.getString(R.string.ai_not_scored), 17f, tempColors(call.temperature).first)
        call.score?.let { words.note(screen.getString(R.string.ai_score, it), 13f) }
        if (call.lead) words.note("✓ " + screen.getString(R.string.ai_lead_saved), 13f, Look.GREEN)
        row.addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        addView(row)
        call.score?.let { gap(10); scoreBar(it, tempColors(call.temperature).first) }
    }
    gap(12)

    card {
        title(screen.getString(R.string.ai_summary), 15f)
        gap(4)
        note(call.summary ?: screen.getString(if (isOver(call)) R.string.ai_writing else R.string.ai_status_active), 15f, Look.TEXT)
        call.need?.let { gap(6); note(screen.getString(R.string.ai_need, it), 14f) }
        call.callbackTime?.let { gap(2); note(screen.getString(R.string.ai_callback, it), 14f) }
    }
    gap(12)

    call.nextStep?.let { next ->
        card(Look.GREEN_SOFT, Look.GREEN_SOFT) {
            title(screen.getString(R.string.ai_next), 15f, Look.GREEN)
            gap(4)
            note(next, 15f, Look.TEXT).setTextIsSelectable(true)
            gap(10)
            row {
                action(screen.getString(R.string.ai_copy), Kind.FLAT) {
                    val clips = context.getSystemService(ClipboardManager::class.java)
                    clips.setPrimaryClip(ClipData.newPlainText("follow-up", next))
                    screen.toast(screen.getString(R.string.ai_copied))
                }
                action(screen.getString(R.string.ai_send_sms), Kind.FLAT) {
                    screen.typed.smsNumber = call.number
                    screen.typed.smsText = ""
                    screen.go(Tab.SMS)
                }
            }
            action(screen.getString(R.string.ai_call_again)) {
                val typed = screen.typed
                typed.aiNumber = call.number
                typed.aiName = call.name.orEmpty()
                typed.aiBriefing = next
                typed.aiGreeting = ""
                typed.aiView = 1
                screen.openAiCall(null)
            }
        }
        gap(12)
    }

    heading(screen.getString(R.string.ai_talk))
    val turns = Link.aiTalk[call.id]
    when {
        turns == null -> empty(screen.getString(R.string.ai_talk_loading))
        turns.isEmpty() -> empty(screen.getString(R.string.ai_talk_none))
        else -> turns.forEach { bubble(screen, it) }
    }
}

private fun LinearLayout.scoreBar(score: Int, color: Int) {
    val track = LinearLayout(context)
    track.background = context.rounded(Look.LINE, 4)
    val fill = View(context)
    fill.background = context.rounded(color, 4)
    track.addView(fill, LinearLayout.LayoutParams(0, MATCH_PARENT, score.coerceIn(1, 100).toFloat()))
    track.addView(View(context), LinearLayout.LayoutParams(0, MATCH_PARENT, (100 - score).coerceAtLeast(0).toFloat()))
    addView(track, LinearLayout.LayoutParams(MATCH_PARENT, context.dp(8)))
}

/** One turn: the AI on the left, the person on the right. */
private fun LinearLayout.bubble(screen: MainActivity, turn: Link.Turn) {
    val box = LinearLayout(context)
    box.orientation = LinearLayout.VERTICAL
    box.gravity = if (turn.byAi) Gravity.START else Gravity.END
    val who = TextView(context)
    who.text = screen.getString(if (turn.byAi) R.string.who_ai else R.string.who_person)
    who.textSize = 12f
    who.setTextColor(Look.MUTED)
    box.addView(who, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    val words = TextView(context)
    words.text = turn.text
    words.textSize = 15f
    words.setTextColor(Look.TEXT)
    words.setTextIsSelectable(true)
    words.setPadding(context.dp(12), context.dp(8), context.dp(12), context.dp(8))
    words.background = context.rounded(if (turn.byAi) Look.NAVY_SOFT else Look.GREEN_SOFT, 14)
    words.maxWidth = (resources.displayMetrics.widthPixels * 0.78).toInt()
    box.addView(words, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    addView(box, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = context.dp(10) })
}
