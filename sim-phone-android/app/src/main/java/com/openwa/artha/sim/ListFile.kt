package com.openwa.artha.sim

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns

/** A call list file picked on the phone, read whole (Artha takes up to 5 MB). */
class ListFile(val bytes: ByteArray, val name: String, val mime: String?) {
    companion object {
        const val MAX_BYTES = 5 * 1024 * 1024

        /** Null when it cannot be read or is too big. Off the main thread. */
        fun read(context: Context, uri: Uri): ListFile? = runCatching {
            val resolver = context.contentResolver
            val mime = resolver.getType(uri)
            val shown = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
            val bytes = resolver.openInputStream(uri)?.use { input ->
                val data = input.readNBytesCompat(MAX_BYTES + 1)
                if (data.size > MAX_BYTES) null else data
            } ?: return null
            ListFile(bytes, fileName(shown, mime), mime)
        }.getOrNull()

        /** Artha reads the type from the name; a Drive file may come without one. */
        fun fileName(shown: String?, mime: String?): String {
            val name = shown?.trim()?.takeIf { it.isNotEmpty() } ?: "list"
            if (name.endsWith(".csv", true) || name.endsWith(".xlsx", true)) return name
            return name + if (mime?.contains("sheet") == true || mime?.contains("excel") == true) ".xlsx" else ".csv"
        }

        /** "Bhavnagar shops.xlsx" becomes the list "Bhavnagar shops". */
        fun listName(fileName: String) = fileName.substringBeforeLast('.').trim().take(150)

        private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (out.size() < limit) {
                val n = read(buffer, 0, minOf(buffer.size, limit - out.size()))
                if (n < 0) break
                out.write(buffer, 0, n)
            }
            return out.toByteArray()
        }
    }
}
