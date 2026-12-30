package com.openwa.artha.sim

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class OutboxTest {
    private var saved: String? = null
    private fun open() = Outbox(saved) { saved = it }
    private fun event(id: String, call: String? = null, type: String = "call") =
        JSONObject().put("eventId", id).put("type", type).put("deviceCallId", call)
    private fun Outbox.nextIds() = next().map { it.getString("eventId") }

    @Test
    fun `keeps an event until it is confirmed, in order, also over a restart`() {
        val outbox = open()
        listOf("1", "2", "3").forEach { outbox.add(event(it)) }
        assertEquals(listOf("1", "2", "3"), outbox.nextIds())
        outbox.remove("2")
        assertEquals(listOf("1", "3"), open().nextIds())
    }

    @Test
    fun `sends an event once for each connection`() {
        val outbox = open()
        outbox.add(event("1"))
        assertEquals(listOf("1"), outbox.nextIds())
        assertEquals(emptyList<String>(), outbox.nextIds())
        outbox.connectionLost()
        assertEquals(listOf("1"), outbox.nextIds())
    }

    @Test
    fun `sends the rest only as the server confirms`() {
        val outbox = open()
        (1..50).forEach { outbox.add(event("$it")) }
        assertEquals(20, outbox.next().size)
        assertEquals(0, outbox.next().size)
        outbox.remove("1")
        assertEquals(listOf("21"), outbox.nextIds())
    }

    @Test
    fun `knows the calls the server has not heard everything about`() {
        val outbox = open()
        outbox.add(event("1", "call-a"))
        outbox.add(event("2", "call-a"))
        outbox.add(event("3"))
        // A note written after a call is not a call that is still open.
        outbox.add(event("4", "call-b", type = "callNote"))
        assertEquals(setOf("call-a"), outbox.openCalls())
    }

    @Test
    fun `starts empty when what was saved cannot be read`() {
        saved = "not json"
        assertEquals(emptyList<String>(), open().nextIds())
    }
}
