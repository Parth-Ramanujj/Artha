package com.openwa.artha.sim

import android.telecom.Call
import android.telecom.CallAudioState
import android.telecom.InCallService

/** Android binds this while there is a call and Artha SIM is the phone app. The sound never passes through here. */
class CallService : InCallService() {
    private val refresh = { Notices.showCall(this) }

    override fun onCreate() {
        super.onCreate()
        Calls.service = this
        Calls.watchers.add(refresh)
    }

    override fun onDestroy() {
        Calls.watchers.remove(refresh)
        if (Calls.service === this) Calls.service = null
        // Android is done with the calls even if it did not say so for each one.
        Calls.live.map { it.call }.forEach(Calls::removed)
        Notices.hideCall(this)
        super.onDestroy()
    }

    override fun onCallAdded(call: Call) {
        Calls.added(call)
        startActivity(InCallActivity.intent(this))
    }

    override fun onCallRemoved(call: Call) = Calls.removed(call)

    @Deprecated("Its replacement needs Android 14")
    override fun onCallAudioStateChanged(audioState: CallAudioState) = Calls.audioChanged(audioState)

    override fun onBringToForeground(showDialpad: Boolean) = startActivity(InCallActivity.intent(this))
}
