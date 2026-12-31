package com.openwa.artha.sim

import org.junit.Assert.assertEquals
import org.junit.Test

class ListBriefingTest {
    @Test
    fun `tells the agent the same words as Artha does`() {
        assertEquals("", listBriefing(null, " "))
        assertEquals(
            "This person runs: Hardware shop. Talk about how we can help this kind of business, in words that fit it.",
            listBriefing(" Hardware shop ", null),
        )
        assertEquals(
            "This person runs: Shop. About their business: Sells tools. " +
                "Talk about how we can help this kind of business, in words that fit it.",
            listBriefing("Shop", "Sells tools"),
        )
    }
}
