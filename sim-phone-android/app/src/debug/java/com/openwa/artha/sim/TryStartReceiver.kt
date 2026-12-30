package com.openwa.artha.sim

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/**
 * Tries HelperStart once, also when the phone is not paired: adb shell am broadcast -f 0x01000000
 * -n com.openwa.artha.sim/.TryStartReceiver
 */
class TryStartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        HelperStart.again()
        thread { HelperStart.keep(context.applicationContext, CallVoice.isReady()) }
    }
}
