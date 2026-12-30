package com.openwa.artha.sim

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Android grants the phone-app role only to an app with a dial pad for `tel:` links. The dial pad is the Phone tab of
 * the main screen: this only opens it, with the number of the link filled in. The person still presses "Call".
 */
class DialActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val open = Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_TAB, Tab.PHONE.name)
        intent.data?.takeIf { it.scheme == "tel" }?.schemeSpecificPart?.let { open.putExtra(MainActivity.EXTRA_NUMBER, it) }
        startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        finish()
    }
}
