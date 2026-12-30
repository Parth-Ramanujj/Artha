package com.openwa.artha.sim

import org.json.JSONArray
import org.json.JSONObject

/**
 * Events the server has not confirmed yet, oldest first. They outlive a lost connection and a restart of the app,
 * so a call made without internet still reaches the history.
 */
class Outbox(saved: String?, private val save: (String) -> Unit) {
    private val events = LinkedHashMap<String, JSONObject>()

    /** Sent on the connection that is open now. */
    private val sent = HashSet<String>()

    init {
        val list = runCatching { JSONArray(saved) }.getOrNull() ?: JSONArray()
        for (i in 0 until list.length()) list.getJSONObject(i).let { events[it.getString("eventId")] = it }
    }

    fun add(event: JSONObject) {
        events[event.getString("eventId")] = event
        while (events.size > MAX) events.remove(events.keys.first())
        persist()
    }

    fun remove(eventId: String) {
        sent.remove(eventId)
        if (events.remove(eventId) != null) persist()
    }

    /** What to send now. Only a few wait for an answer at a time: the server cuts off a phone that floods it. */
    fun next(): List<JSONObject> {
        val waiting = sent.count { it in events }
        val batch = events.values.filter { it.getString("eventId") !in sent }.take(maxOf(0, IN_FLIGHT - waiting))
        batch.forEach { sent.add(it.getString("eventId")) }
        return batch
    }

    fun connectionLost() = sent.clear()

    /** Calls with something the server does not know yet. */
    fun openCalls(): Set<String> =
        events.values.filter { it.optString("type") == "call" }.mapNotNull { it.optString("deviceCallId").ifEmpty { null } }.toSet()

    fun clear() {
        sent.clear()
        events.clear()
        persist()
    }

    private fun persist() = save(JSONArray(events.values).toString())

    private companion object {
        const val MAX = 500
        const val IN_FLIGHT = 20
    }
}
