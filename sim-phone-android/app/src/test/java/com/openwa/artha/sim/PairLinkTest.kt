package com.openwa.artha.sim

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairLinkTest {
    @Test
    fun `reads the dashboard's QR code`() {
        // As URLSearchParams on the server writes it.
        val link = PairLink.parse("artha-sim://pair?server=https%3A%2F%2Fartha.example.com&code=ABCDEFGHJK")
        assertEquals(PairLink("https://artha.example.com", "ABCDEFGHJK"), link)
    }

    @Test
    fun `refuses other codes`() {
        for (text in listOf("", "https://artha.example.com", "artha-sim://pair", "artha-sim://pair?code=A", "artha-sim://other?server=a&code=b", "a b")) {
            assertNull(text, PairLink.parse(text))
        }
    }

    @Test
    fun `keeps only the address of the server`() {
        assertEquals("https://artha.example.com", cleanServer(" artha.example.com/ ", false))
        assertEquals("https://artha.example.com:8443", cleanServer("https://artha.example.com:8443/sim-phone?x=1", false))
        assertEquals("http://10.0.2.2:2785", cleanServer("http://10.0.2.2:2785", true))
    }

    @Test
    fun `refuses an address that would send the login unprotected or elsewhere`() {
        for (text in listOf("http://artha.example.com", "ftp://artha.example.com", "https://user@evil.example", "https://", "")) {
            assertNull(text, cleanServer(text, false))
        }
    }
}
