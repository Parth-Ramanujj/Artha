package com.openwa.artha.sim

import org.json.JSONArray
import org.json.JSONObject

/** The SMS Artha sent from this phone, newest first: from the dashboard and from the SMS tab. Received SMS are never read. */
class SentSms(saved: String?, private val save: (String) -> Unit) {
    data class Item(
        val id: String,
        val number: String,
        val text: String,
        val at: Long,
        val status: String,
        val fromDashboard: Boolean,
    )

    var items: List<Item> = parse(saved)
        private set

    fun add(item: Item) {
        items = (listOf(item.copy(text = item.text.take(TEXT))) + items.filter { it.id != item.id }).take(MAX)
        persist()
    }

    /** `sent`, `delivered` or `failed`. A later report never takes "delivered" back to "sent". */
    fun update(id: String, status: String) {
        val old = items.find { it.id == id } ?: return
        if (old.status == "delivered" && status == "sent") return
        items = items.map { if (it.id == id) it.copy(status = status) else it }
        persist()
    }

    fun clear() {
        items = emptyList()
        persist()
    }

    private fun persist() = save(
        JSONArray(
            items.map {
                JSONObject().put("id", it.id).put("number", it.number).put("text", it.text).put("at", it.at)
                    .put("status", it.status).put("fromDashboard", it.fromDashboard)
            },
        ).toString(),
    )

    companion object {
        const val MAX = 200
        private const val TEXT = 300

        private fun parse(saved: String?): List<Item> {
            val list = runCatching { JSONArray(saved) }.getOrNull() ?: return emptyList()
            return (0 until list.length()).mapNotNull { i ->
                val o = list.optJSONObject(i) ?: return@mapNotNull null
                Item(
                    o.optString("id"), o.optString("number"), o.optString("text"), o.optLong("at"),
                    o.optString("status", "sending"), o.optBoolean("fromDashboard"),
                )
            }
        }
    }
}
