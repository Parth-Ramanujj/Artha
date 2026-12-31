package com.openwa.artha.sim

import android.Manifest.permission.READ_CALL_LOG
import android.content.Context
import android.os.Bundle
import android.provider.CallLog.Calls
import org.json.JSONObject

/** The phone's own call history (Android's call log). Read only after the person allowed it. */
object CallHistory {
    data class Row(
        val id: Long,
        val number: String,
        val name: String?,
        val type: Int,
        val at: Long,
        val seconds: Long,
        val accountId: String?,
    )

    /** The filters of the Calls tab: the call types each one shows, or null for all. */
    val FILTERS: List<Set<Int>?> = listOf(
        null,
        setOf(Calls.INCOMING_TYPE),
        setOf(Calls.OUTGOING_TYPE),
        setOf(Calls.MISSED_TYPE, Calls.REJECTED_TYPE),
    )

    fun allowed(context: Context) = Access.has(context, READ_CALL_LOG)

    /** The newest calls first. Call off the main thread. */
    fun newest(context: Context, types: Set<Int>?, limit: Int = 200): List<Row> {
        val where = types?.let { "${Calls.TYPE} IN (${it.joinToString(",")})" }
        return query(context, where, null, "${Calls.DATE} DESC", limit)
    }

    /** Calls after the row id `after`, oldest first, for Artha. Call off the main thread. */
    fun since(context: Context, after: Long, limit: Int): List<Row> =
        query(context, "${Calls._ID} > ?", arrayOf(after.toString()), "${Calls._ID} ASC", limit)

    private fun query(context: Context, where: String?, args: Array<String>?, order: String, limit: Int): List<Row> {
        if (!allowed(context)) return emptyList()
        val columns = arrayOf(
            Calls._ID, Calls.NUMBER, Calls.CACHED_NAME, Calls.TYPE, Calls.DATE, Calls.DURATION, Calls.PHONE_ACCOUNT_ID,
        )
        val query = Bundle().apply {
            where?.let { putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, it) }
            args?.let { putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, it) }
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SORT_ORDER, order)
            putInt(android.content.ContentResolver.QUERY_ARG_LIMIT, limit)
        }
        val rows = mutableListOf<Row>()
        runCatching {
            context.contentResolver.query(Calls.CONTENT_URI, columns, query, null)?.use { c ->
                while (c.moveToNext()) {
                    rows += Row(
                        c.getLong(0), c.getString(1).orEmpty(), c.getString(2)?.takeIf { it.isNotBlank() },
                        c.getInt(3), c.getLong(4), c.getLong(5), c.getString(6),
                    )
                }
            }
        }
        return rows.take(limit) // an older Android may not know the limit argument
    }

    /** Direction and result in Artha's words, or null for kinds Artha does not keep (voicemail, blocked). */
    fun kind(type: Int, seconds: Long): Pair<String, String>? = when (type) {
        Calls.INCOMING_TYPE -> "in" to if (seconds > 0) "answered" else "no_answer"
        Calls.OUTGOING_TYPE -> "out" to if (seconds > 0) "answered" else "no_answer"
        Calls.MISSED_TYPE -> "in" to "missed"
        Calls.REJECTED_TYPE -> "in" to "rejected"
        else -> null
    }

    /** One entry of the `history` message, or null when it is not sent. */
    fun entry(row: Row, slot: Int?): JSONObject? {
        val (direction, outcome) = kind(row.type, row.seconds) ?: return null
        val number = row.number.take(20).ifEmpty { return null } // a hidden number
        return JSONObject()
            .put("id", row.id.toString())
            .put("number", number)
            .put("direction", direction)
            .put("outcome", outcome)
            .put("at", row.at)
            .put("seconds", row.seconds.coerceIn(0, 86_400))
            .apply {
                row.name?.let { put("name", it.take(200)) }
                slot?.let { put("slot", it) }
            }
    }
}
