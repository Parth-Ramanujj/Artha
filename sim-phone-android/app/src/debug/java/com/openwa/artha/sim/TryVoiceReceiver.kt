package com.openwa.artha.sim

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Tries Artha's voice without a call, with the helper started as "start-call-sound.cmd dry". `path` is the sound path
 * of a test call: adb shell am broadcast -n com.openwa.artha.sim/.TryVoiceReceiver --es path "/api/...?token=..."
 */
class TryVoiceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Log.i("ArthaVoice", "Trying")
        Link.voice(intent.getStringExtra("path").orEmpty()) { Log.i("ArthaVoice", "Over") }
    }
}
