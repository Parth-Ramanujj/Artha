package com.openwa.artha.sim

import android.content.Context
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

/**
 * Started by Shizuku in its own process, as the debugging user, so the app can start the call sound helper without a
 * computer. Reachable only through the binder Shizuku hands to this app; never exported.
 */
class ShellService() : IShell.Stub() {
    @Suppress("UNUSED_PARAMETER")
    constructor(context: Context) : this()

    override fun destroy() {
        exitProcess(0)
    }

    override fun run(command: String): String {
        val process = ProcessBuilder("sh", "-c", command).redirectErrorStream(true).start()
        return try {
            val text = process.inputStream.bufferedReader().use { it.readText() }
            process.waitFor(15, TimeUnit.SECONDS)
            text.take(4_000)
        } finally {
            process.destroy()
        }
    }
}
