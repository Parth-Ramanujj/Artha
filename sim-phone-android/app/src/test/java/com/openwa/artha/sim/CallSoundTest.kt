package com.openwa.artha.sim

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class CallSoundTest {
    @Test
    fun `sound survives the way over a phone line`() {
        assertEquals(0xFF.toByte(), CallSound.toMulaw(0))
        assertEquals(0x80.toByte(), CallSound.toMulaw(Short.MAX_VALUE))
        assertEquals(0x00.toByte(), CallSound.toMulaw(Short.MIN_VALUE))
        for (loud in Short.MIN_VALUE..Short.MAX_VALUE step 37) {
            val back = CallSound.toLinear(CallSound.toMulaw(loud.toShort())).toInt()
            assertTrue("$loud came back as $back", abs(back - loud) <= abs(loud) / 16 + 8 || abs(loud) > 32_000)
        }
    }
}
