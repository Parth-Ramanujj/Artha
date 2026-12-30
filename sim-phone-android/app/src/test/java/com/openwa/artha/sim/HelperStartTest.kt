package com.openwa.artha.sim

import org.junit.Assert.assertTrue
import org.junit.Test

/** The command every way (computer, Shizuku, pairing on the phone) uses to start the call sound helper. */
class HelperStartTest {
    @Test
    fun startsCallSoundFromThisApk() {
        val command = HelperStart.command("/data/app/x/base.apk")
        assertTrue(command.startsWith("export CLASSPATH='/data/app/x/base.apk';"))
        assertTrue(command.contains("app_process / ${CallSound::class.java.name}"))
        assertTrue(command.contains("setsid nohup"))
    }
}
