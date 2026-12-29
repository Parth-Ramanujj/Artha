package com.openwa.artha.sim

import android.text.InputType
import android.widget.LinearLayout

fun MainActivity.aiState() =
    "${Link.store.isPaired} ${Link.isOnline} ${Link.agents.joinToString { it.id + it.name }} ${typed.aiAgent} ${typed.aiBusy} ${typed.aiResult}"

/** Starts an AI call with one of the agents that use this phone. What the AI may say is set in the agent on the dashboard. */
fun LinearLayout.aiTab(screen: MainActivity) {
    val typed = screen.typed
    heading(screen.getString(R.string.ai_title))
    note(screen.getString(R.string.ai_help), 14f)
    gap(12)
    if (!Link.store.isPaired || !Link.isOnline) {
        card {
            note(screen.getString(if (Link.store.isPaired) R.string.not_connected else R.string.pair_first), 15f, Look.TEXT)
            gap(10)
            action(screen.getString(R.string.tab_link), Kind.DARK) { screen.go(Tab.LINK) }
        }
        return
    }
    val agents = Link.agents
    if (agents.isEmpty()) {
        card { note(screen.getString(R.string.ai_no_agents), 15f, Look.TEXT) }
        return
    }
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
        action(screen.getString(if (typed.aiBusy) R.string.ai_starting else R.string.ai_start)) { start(screen) }.isEnabled = !typed.aiBusy
        typed.aiResult?.let { note(it, 14f, if (typed.aiFailed) Look.RED else Look.GREEN) }
        action(screen.getString(R.string.ai_call_myself), Kind.FLAT) { screen.call(typed.aiNumber) }
    }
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
