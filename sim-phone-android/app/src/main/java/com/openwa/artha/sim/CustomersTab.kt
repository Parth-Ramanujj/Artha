package com.openwa.artha.sim

import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView

fun MainActivity.customersState() = with(typed) {
    "${Link.store.isPaired} ${Link.isOnline} ${Link.lists?.hashCode()} ${Link.listPage?.hashCode()} $listOpen $personOpen " +
        "$listFilter $listPageNo $listBusy $listResult $uploading $listAgent $listOnlyNew $listConsent ${Link.agents.size} ${edits.hashCode()}"
}

/** Status changes made on this phone, shown at once while Artha saves them: status and when. */
private val edits = HashMap<String, Pair<String, Long>>()

/** A change made here wins for 15 seconds; after that, what Artha says (a later call may have changed it). */
private fun statusOf(p: Link.ListPerson): String {
    val (status, at) = edits[p.id] ?: return p.status
    if (status == p.status || System.currentTimeMillis() - at > 15_000) edits.remove(p.id)
    return status.takeIf { edits.containsKey(p.id) } ?: p.status
}
private val main by lazy { Handler(Looper.getMainLooper()) }

/** The statuses a person can be given by hand, in the order they are offered. */
private val PICKABLE = listOf("interested", "callback", "no_answer", "not_interested", "wrong_number", "do_not_call")
private val FILTERS = listOf(null, "new", "interested", "callback", "no_answer", "not_interested")

/** What the agent is told about a person of a list; the same words as Artha's own (contacts.ts listBriefing). */
fun listBriefing(company: String?, about: String?): String {
    val parts = listOfNotNull(
        company?.trim()?.takeIf { it.isNotEmpty() }?.let { "This person runs: $it." },
        about?.trim()?.takeIf { it.isNotEmpty() }?.let { "About their business: $it." },
    )
    if (parts.isEmpty()) return ""
    return (parts + "Talk about how we can help this kind of business, in words that fit it.").joinToString(" ")
}

/**
 * Call lists (plan 030): lists uploaded here or on the dashboard, each person's status after every call, and buttons
 * to call a person, AI-call them, or AI-call the whole list.
 */
fun LinearLayout.customersTab(screen: MainActivity) {
    val typed = screen.typed
    if (!Link.isOnline) {
        heading(screen.getString(R.string.tab_customers))
        card {
            note(screen.getString(R.string.not_connected), 15f, Look.TEXT)
            gap(10)
            action(screen.getString(R.string.tab_link), Kind.DARK) { screen.go(Tab.LINK) }
        }
        return
    }
    val list = typed.listOpen?.let { id -> Link.lists?.find { it.id == id } }
    if (list == null) return listsPage(screen)
    val page = Link.listPage?.takeIf { it.listId == list.id }
    val person = typed.personOpen?.let { id -> page?.people?.find { it.id == id } }
    if (person != null) personPage(screen, list, person) else listPage(screen, list, page)
}

// ── all lists ──

private fun LinearLayout.listsPage(screen: MainActivity) {
    val typed = screen.typed
    heading(screen.getString(R.string.customers_title))
    card {
        title(screen.getString(R.string.list_upload_title), 16f)
        note(screen.getString(R.string.list_columns), 13f)
        gap(8)
        input(screen.getString(R.string.list_name), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS, typed.uploadName, max = 150) {
            typed.uploadName = it
        }
        action(screen.getString(if (typed.uploading) R.string.list_uploading else R.string.list_upload)) {
            screen.pickListFile()
        }.isEnabled = !typed.uploading
    }
    val lists = Link.lists ?: return empty(screen.getString(R.string.ai_calls_loading)).let {}
    if (lists.isEmpty()) return empty(screen.getString(R.string.list_empty)).let {}
    lists.forEach { list ->
        card {
            isClickable = true
            background = context.pressable(Look.WHITE, 18, Look.LINE)
            setOnClickListener { screen.openList(list.id) }
            title(list.name, 16f)
            note(screen.getString(R.string.list_people, list.total), 13f)
            val counts = listOf("interested", "callback", "new", "no_answer", "not_interested")
                .mapNotNull { s -> list.counts[s]?.takeIf { it > 0 }?.let { "${statusLabel(screen, s)} $it" } }
            if (counts.isNotEmpty()) note(counts.joinToString(" · "), 13f, Look.TEXT).setPadding(0, context.dp(4), 0, 0)
        }
    }
}

// ── one list ──

private fun LinearLayout.listPage(screen: MainActivity, list: Link.CallList, page: Link.ListPage?) {
    val typed = screen.typed
    heading(list.name, screen.getString(R.string.ai_back)) { screen.openList(null) }
    note(screen.getString(R.string.list_people, list.total), 13f)
    gap(8)
    scrollChips(FILTERS.map { it?.let { s -> statusLabel(screen, s) } ?: screen.getString(R.string.list_all) }, FILTERS.indexOf(typed.listFilter)) {
        typed.listFilter = FILTERS[it]
        typed.listPageNo = 1
        Link.askListPage(list.id, typed.listFilter, 1)
        screen.show()
    }
    if (page == null) {
        empty(screen.getString(R.string.ai_calls_loading))
    } else if (page.people.isEmpty()) {
        empty(screen.getString(R.string.list_nobody))
    } else {
        card {
            setPadding(0, context.dp(4), 0, context.dp(4))
            page.people.forEachIndexed { i, p ->
                if (i > 0) addView(View(context).apply { setBackgroundColor(Look.LINE) }, LinearLayout.LayoutParams(MATCH_PARENT, 1))
                addView(personRow(screen, list.id, p))
            }
        }
        row {
            if (typed.listPageNo > 1) action(screen.getString(R.string.list_previous), Kind.FLAT) { turn(screen, list.id, -1) }
            if (page.total > typed.listPageNo * 50) action(screen.getString(R.string.list_next), Kind.FLAT) { turn(screen, list.id, 1) }
        }
    }
    aiCallCard(screen, list)
}

private fun turn(screen: MainActivity, listId: String, by: Int) {
    screen.typed.listPageNo += by
    Link.askListPage(listId, screen.typed.listFilter, screen.typed.listPageNo)
    screen.show()
}

private fun personRow(screen: MainActivity, listId: String, p: Link.ListPerson): LinearLayout {
    val status = statusOf(p)
    val line = LinearLayout(screen)
    line.gravity = Gravity.TOP
    line.setPadding(screen.dp(14), screen.dp(12), screen.dp(14), screen.dp(12))
    line.background = screen.pressable(0x00000000, 0)
    line.isClickable = true
    line.setOnClickListener { screen.openList(listId, p.id) }
    line.addView(badge(screen, p.score, status), LinearLayout.LayoutParams(screen.dp(44), screen.dp(44)).apply { marginEnd = screen.dp(12) })
    val words = LinearLayout(screen)
    words.orientation = LinearLayout.VERTICAL
    words.title(p.name ?: p.phone, 16f)
    words.note(listOfNotNull(p.company, if (p.name != null) p.phone else null).joinToString(" · "), 13f)
    words.note(statusLabel(screen, status), 13f, statusColor(status)).setTypeface(null, Typeface.BOLD)
    p.nextStep?.let { next ->
        words.note("➜ $next", 13f, Look.GREEN).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
    }
    line.addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    return line
}

private fun badge(screen: MainActivity, score: Int?, status: String): TextView = TextView(screen).apply {
    text = score?.toString() ?: "–"
    textSize = 16f
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER
    setTextColor(statusColor(status))
    background = screen.rounded(softOf(status), 22)
    contentDescription = score?.let { screen.getString(R.string.ai_score, it) } ?: screen.getString(R.string.ai_not_scored)
}

private fun LinearLayout.aiCallCard(screen: MainActivity, list: Link.CallList) {
    val typed = screen.typed
    val agents = Link.agents
    if (!Link.store.aiAllowed || agents.isEmpty()) return
    gap(4)
    card {
        title(screen.getString(R.string.list_ai_title), 16f)
        note(screen.getString(R.string.list_ai_help), 13f)
        gap(8)
        val agent = agents.find { it.id == typed.listAgent } ?: agents.first()
        typed.listAgent = agent.id
        if (agents.size > 1) {
            scrollChips(agents.map { it.name }, agents.indexOf(agent)) {
                typed.listAgent = agents[it].id
                screen.show()
            }
        }
        chips(listOf(screen.getString(R.string.list_only_new), screen.getString(R.string.list_not_done)), if (typed.listOnlyNew) 0 else 1) {
            typed.listOnlyNew = it == 0
            screen.show()
        }
        val consent = CheckBox(context)
        consent.text = screen.getString(R.string.list_consent)
        consent.textSize = 14f
        consent.setTextColor(Look.TEXT)
        consent.isChecked = typed.listConsent
        consent.setOnCheckedChangeListener { _, on ->
            typed.listConsent = on
            screen.show()
        }
        addView(consent, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = context.dp(8) })
        action(screen.getString(if (typed.listBusy) R.string.ai_starting else R.string.list_ai_start)) {
            typed.listBusy = true
            typed.listResult = null
            screen.show()
            Link.callList(list.id, agent.id, typed.listOnlyNew) { error, queued ->
                typed.listBusy = false
                typed.listConsent = error != null && typed.listConsent
                typed.listResult = error ?: screen.getString(R.string.list_ai_queued, queued)
                Link.askListPage(list.id, typed.listFilter, typed.listPageNo)
                screen.show(force = true)
            }
        }.apply {
            isEnabled = typed.listConsent && !typed.listBusy
            alpha = if (isEnabled) 1f else 0.4f
        }
        typed.listResult?.let { note(it, 14f, Look.TEXT).setPadding(0, context.dp(8), 0, 0) }
    }
}

// ── one person ──

private fun LinearLayout.personPage(screen: MainActivity, list: Link.CallList, p: Link.ListPerson) {
    val typed = screen.typed
    val status = statusOf(p)
    heading(p.name ?: p.phone, screen.getString(R.string.ai_back)) { screen.openList(list.id) }
    note(listOfNotNull(p.phone, p.company).joinToString(" · "), 14f)
    p.about?.let { note(it, 14f, Look.TEXT).setPadding(0, context.dp(4), 0, 0) }
    p.lastCallAt?.let {
        note(screen.getString(R.string.list_last_call, DateUtils.getRelativeTimeSpanString(it, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)), 13f)
    }
    gap(12)
    row {
        action(screen.getString(R.string.call)) { screen.call(p.phone) }
        if (Link.store.aiAllowed && Link.agents.isNotEmpty()) {
            action(screen.getString(R.string.ai_call), Kind.DARK) {
                typed.aiNumber = p.phone
                typed.aiName = p.name.orEmpty()
                typed.aiGreeting = ""
                typed.aiBriefing = listOfNotNull(listBriefing(p.company, p.about).ifEmpty { null }, p.nextStep?.let { "Planned for this call: $it" })
                    .joinToString("\n")
                typed.aiView = 1
                screen.go(Tab.AI)
            }
        }
    }
    gap(12)
    card {
        row {
            addView(badge(screen, p.score, status), LinearLayout.LayoutParams(context.dp(48), context.dp(48)).apply { marginEnd = context.dp(12) })
            val words = LinearLayout(context)
            words.orientation = LinearLayout.VERTICAL
            words.title(statusLabel(screen, status), 17f, statusColor(status))
            p.score?.let { words.note(screen.getString(R.string.ai_score, it), 13f) }
            addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        }
        gap(10)
        note(screen.getString(R.string.list_set_status), 13f)
        PICKABLE.chunked(2).forEach { pair ->
            chips(pair.map { statusLabel(screen, it) }, pair.indexOf(status)) { i ->
                edits[p.id] = pair[i] to System.currentTimeMillis()
                Link.updatePerson(list.id, p.id, pair[i], null)
                // Artha saves it in turn; the page is asked again once it has.
                main.postDelayed({ Link.askListPage(list.id, typed.listFilter, typed.listPageNo) }, 1_500)
                screen.show()
            }
        }
    }
    if (p.lastSummary != null || p.nextStep != null) {
        card {
            p.lastSummary?.let {
                title(screen.getString(R.string.ai_summary), 15f)
                gap(4)
                note(it, 15f, Look.TEXT)
            }
            p.nextStep?.let {
                gap(10)
                card(Look.GREEN_SOFT, Look.GREEN_SOFT) {
                    title(screen.getString(R.string.brief_next), 14f, Look.GREEN)
                    gap(2)
                    note(it, 15f, Look.TEXT)
                }
            }
        }
    }
    card {
        input(screen.getString(R.string.list_notes), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, typed.personNotes ?: p.notes.orEmpty(), lines = 3, max = 1000, label = true) {
            typed.personNotes = it
        }
        action(screen.getString(R.string.note_save), Kind.DARK) {
            Link.updatePerson(list.id, p.id, null, typed.personNotes ?: p.notes.orEmpty())
            screen.toast(screen.getString(R.string.note_saved))
            main.postDelayed({ Link.askListPage(list.id, typed.listFilter, typed.listPageNo) }, 1_500)
        }
    }
}

// ── words and colours ──

private fun statusLabel(screen: MainActivity, status: String): String = screen.getString(
    when (status) {
        "calling" -> R.string.status_calling
        "no_answer" -> R.string.status_no_answer
        "interested" -> R.string.reply_interested
        "callback" -> R.string.reply_callback
        "not_interested" -> R.string.reply_not_interested
        "wrong_number" -> R.string.reply_wrong
        "do_not_call" -> R.string.reply_do_not_call
        else -> R.string.status_new
    },
)

private fun statusColor(status: String) = when (status) {
    "interested" -> Look.GREEN
    "callback", "calling" -> Look.NAVY
    "no_answer" -> Look.AMBER
    "do_not_call" -> Look.RED
    else -> Look.MUTED
}

private fun softOf(status: String) = when (status) {
    "interested" -> Look.GREEN_SOFT
    "no_answer" -> Look.AMBER_BG
    "do_not_call" -> Look.RED_SOFT
    else -> Look.NAVY_SOFT
}
