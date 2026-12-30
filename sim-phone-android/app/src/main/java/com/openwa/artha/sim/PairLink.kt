package com.openwa.artha.sim

import java.net.URI
import java.net.URLDecoder

/** What the QR code of the dashboard says: `artha-sim://pair?server=https%3A%2F%2F…&code=…`. */
data class PairLink(val server: String, val code: String) {
    companion object {
        fun parse(text: String): PairLink? {
            val uri = runCatching { URI(text.trim()) }.getOrNull() ?: return null
            if (uri.scheme != "artha-sim" || uri.host != "pair") return null
            val query = uri.rawQuery.orEmpty().split('&').associate {
                it.substringBefore('=') to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
            }
            val server = query["server"].orEmpty()
            val code = query["code"].orEmpty()
            return if (server.isBlank() || code.isBlank()) null else PairLink(server, code)
        }
    }
}

/** The server's address without path or trailing slash, or null when it is no address the app may use. */
fun cleanServer(typed: String, allowHttp: Boolean): String? {
    val text = typed.trim().let { if ("://" in it) it else "https://$it" }
    val uri = runCatching { URI(text) }.getOrNull() ?: return null
    if (uri.host.isNullOrEmpty() || uri.userInfo != null) return null
    if (uri.scheme != "https" && !(allowHttp && uri.scheme == "http")) return null
    return "${uri.scheme}://${uri.rawAuthority}"
}
