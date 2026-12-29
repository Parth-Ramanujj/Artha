package com.openwa.artha.sim

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppTabsTest {
    @Test
    fun sentSmsKeepsTheNewest200AndSurvivesARestart() {
        var saved: String? = null
        val list = SentSms(null) { saved = it }
        repeat(205) { list.add(SentSms.Item("id$it", "+91987654321$it", "x".repeat(400), it.toLong(), "sending", false)) }
        assertEquals(SentSms.MAX, list.items.size)
        assertEquals("id204", list.items.first().id)
        assertEquals(300, list.items.first().text.length)
        list.update("id204", "delivered")
        list.update("id204", "sent") // a late "sent" report does not undo "delivered"
        val again = SentSms(saved) {}
        assertEquals(list.items, again.items)
        assertEquals("delivered", again.items.first().status)
    }

    @Test
    fun theSameSmsIsListedOnce() {
        val list = SentSms(null) {}
        list.add(SentSms.Item("a", "1", "hi", 1, "sending", true))
        list.add(SentSms.Item("a", "1", "hi", 2, "sending", true))
        assertEquals(1, list.items.size)
    }

    @Test
    fun theActivityListKeepsTheNewestLinesFirst() {
        val lines = BridgeLog.Lines(3)
        listOf("1", "2", "3", "4").forEach(lines::add)
        assertEquals(listOf("4", "3", "2"), lines.all)
    }

    @Test
    fun numbersAreShortened() {
        assertEquals("…3210", masked("+91 98765 43210"))
        assertEquals("112", masked("112"))
        assertEquals("?", masked(""))
    }

    @Test
    fun callKindsInArthasWords() {
        assertEquals("in" to "answered", CallHistory.kind(1, 30))
        assertEquals("in" to "no_answer", CallHistory.kind(1, 0))
        assertEquals("out" to "answered", CallHistory.kind(2, 5))
        assertEquals("out" to "no_answer", CallHistory.kind(2, 0))
        assertEquals("in" to "missed", CallHistory.kind(3, 0))
        assertEquals("in" to "rejected", CallHistory.kind(5, 0))
        assertNull(CallHistory.kind(4, 0)) // voicemail
        assertNull(CallHistory.kind(6, 0)) // blocked
    }

    @Test
    fun aHistoryEntryForArtha() {
        val row = CallHistory.Row(42, "+919876543210", "Asha", 3, 1_798_000_000_000, 0, null)
        val entry = CallHistory.entry(row, 1)!!
        assertEquals("42", entry.getString("id"))
        assertEquals("missed", entry.getString("outcome"))
        assertEquals("Asha", entry.getString("name"))
        assertEquals(1, entry.getInt("slot"))
        assertNull(CallHistory.entry(row.copy(number = ""), null)) // a hidden number
    }
}
