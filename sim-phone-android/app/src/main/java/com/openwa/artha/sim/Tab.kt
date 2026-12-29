package com.openwa.artha.sim

/** The tabs at the bottom of the main screen, in their order. */
enum class Tab(val label: Int, val icon: Int) {
    PHONE(R.string.tab_phone, R.drawable.ic_tab_phone),
    CALLS(R.string.tab_calls, R.drawable.ic_tab_calls),
    SMS(R.string.tab_sms, R.drawable.ic_tab_sms),
    AI(R.string.tab_ai, R.drawable.ic_tab_ai),
    LINK(R.string.tab_link, R.drawable.ic_tab_link),
}
