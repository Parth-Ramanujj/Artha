package com.openwa.artha.sim

import android.annotation.SuppressLint
import java.io.DataInputStream
import java.io.IOException
import java.math.BigInteger
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Principal
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.RSAPrivateCrtKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.RSAPublicKeySpec
import java.util.Base64
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager

/**
 * The part of Android's debugging protocol that runs one command as the user of USB debugging, on this phone itself.
 * https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/protocol.txt
 */
object Adb {
    private const val CNXN = 0x4e584e43
    private const val AUTH = 0x48545541
    private const val STLS = 0x534c5453
    private const val OPEN = 0x4e45504f
    private const val OKAY = 0x59414b4f
    private const val WRTE = 0x45545257
    private const val CLSE = 0x45534c43
    private const val VERSION = 0x01000001
    private const val TLS_VERSION = 0x01000000
    private const val MAX_DATA = 4096
    private const val ANSWER_MS = 15_000
    private const val PERSON_MS = 60_000 // someone has to press "Allow" on the phone

    private class Message(val command: Int, val arg0: Int, val data: ByteArray)

    /**
     * Returns what the command printed. Fails with an IOException when the phone does not let this key in; `letIn` is
     * called as soon as it does.
     */
    fun run(port: Int, key: KeyPair, command: String, letIn: () -> Unit = {}): String = Socket().use { plain ->
        plain.connect(InetSocketAddress("127.0.0.1", port), 3000)
        plain.soTimeout = ANSWER_MS
        var socket = plain
        var input = DataInputStream(socket.getInputStream())
        fun send(command: Int, arg0: Int, arg1: Int, data: ByteArray = ByteArray(0)) {
            val head = ByteBuffer.allocate(24 + data.size).order(ByteOrder.LITTLE_ENDIAN)
            head.putInt(command).putInt(arg0).putInt(arg1).putInt(data.size)
            head.putInt(data.sumOf { it.toInt() and 0xff }).putInt(command.inv()).put(data)
            socket.getOutputStream().run { write(head.array()); flush() }
        }
        fun take(): Message {
            val head = ByteBuffer.wrap(ByteArray(24).also(input::readFully)).order(ByteOrder.LITTLE_ENDIAN)
            val size = head.getInt(12)
            if (size !in 0..MAX_DATA || head.getInt(20) != head.getInt(0).inv()) throw IOException("Not the debugging protocol")
            return Message(head.getInt(0), head.getInt(4), ByteArray(size).also(input::readFully))
        }

        send(CNXN, VERSION, MAX_DATA, "host::\u0000".toByteArray())
        var signed = false
        while (true) {
            val message = take()
            when (message.command) {
                CNXN -> break
                STLS -> {
                    send(STLS, TLS_VERSION, 0)
                    socket = secure(plain, port, key)
                    input = DataInputStream(socket.getInputStream())
                }
                AUTH -> if (!signed) {
                    send(AUTH, 2, 0, sign(message.data, key.private))
                    signed = true
                } else { // the phone does not know this key yet: it asks the person
                    plain.soTimeout = PERSON_MS
                    send(AUTH, 3, 0, "${publicKey(key.public as RSAPublicKey)} artha-sim@phone\u0000".toByteArray())
                }
                else -> throw IOException("Unexpected answer")
            }
        }
        letIn()
        plain.soTimeout = ANSWER_MS
        send(OPEN, 1, 0, "shell:$command\u0000".toByteArray())
        val printed = StringBuilder()
        while (true) {
            val message = take()
            if (message.command == CLSE) break
            if (message.command != WRTE) continue
            printed.append(String(message.data))
            send(OKAY, 1, message.arg0)
        }
        printed.toString()
    }

    fun newKey(): KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()

    fun save(key: KeyPair): String = Base64.getEncoder().encodeToString(key.private.encoded)

    fun load(saved: String): KeyPair {
        val rsa = KeyFactory.getInstance("RSA")
        val private = rsa.generatePrivate(PKCS8EncodedKeySpec(Base64.getDecoder().decode(saved))) as RSAPrivateCrtKey
        return KeyPair(rsa.generatePublic(RSAPublicKeySpec(private.modulus, private.publicExponent)), private)
    }

    /** The phone signs in with the 20 bytes it was sent, taken as a SHA-1 hash. */
    private fun sign(token: ByteArray, key: PrivateKey): ByteArray = Signature.getInstance("NONEwithRSA").run {
        initSign(key)
        update(hex("3021300906052b0e03021a05000414") + token)
        sign()
    }

    /** Android's own way to write down a 2048 bit public key. */
    fun publicKey(key: RSAPublicKey): String {
        val word = BigInteger.ONE.shiftLeft(32)
        fun little(number: BigInteger) = ByteArray(256).also { out ->
            number.toByteArray().reversed().take(256).forEachIndexed { i, byte -> out[i] = byte }
        }
        val bytes = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(64)
            .putInt((word - key.modulus.modInverse(word)).toInt())
            .put(little(key.modulus))
            .put(little(BigInteger.ONE.shiftLeft(4096).mod(key.modulus)))
            .putInt(key.publicExponent.toInt())
        return Base64.getEncoder().encodeToString(bytes.array())
    }

    private fun secure(plain: Socket, port: Int, key: KeyPair): SSLSocket {
        val mine = certificate(key)
        val keys = object : X509ExtendedKeyManager() {
            override fun chooseClientAlias(types: Array<String>?, issuers: Array<Principal>?, socket: Socket?) = "key"
            override fun chooseEngineClientAlias(types: Array<String>?, issuers: Array<Principal>?, engine: SSLEngine?) = "key"
            override fun getCertificateChain(alias: String?) = arrayOf(mine)
            override fun getPrivateKey(alias: String?): PrivateKey = key.private
            override fun getClientAliases(type: String?, issuers: Array<Principal>?) = arrayOf("key")
            override fun getServerAliases(type: String?, issuers: Array<Principal>?): Array<String>? = null
            override fun chooseServerAlias(type: String?, issuers: Array<Principal>?, socket: Socket?): String? = null
        }
        // Android makes a new certificate at every start, so there is nothing to compare it with. The other end is
        // this phone itself, and nothing secret is sent to it.
        @SuppressLint("CustomX509TrustManager", "TrustAllX509TrustManager")
        val anyone = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>?, type: String?) = Unit
            override fun checkServerTrusted(chain: Array<X509Certificate>?, type: String?) = Unit
            override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
        }
        val tls = SSLContext.getInstance("TLSv1.3").apply { init(arrayOf(keys), arrayOf(anyone), null) }
        return (tls.socketFactory.createSocket(plain, "127.0.0.1", port, true) as SSLSocket).apply { startHandshake() }
    }

    /** TLS wants the key inside a certificate. Android looks only at the key, so it signs itself. */
    fun certificate(key: KeyPair): X509Certificate {
        val rsaSha256 = hex("300d06092a864886f70d01010b0500")
        val name = der(0x30, der(0x31, der(0x30, hex("0603550403"), der(0x0c, "Artha SIM".toByteArray()))))
        val dates = der(0x30, der(0x17, "260101000000Z".toByteArray()), der(0x18, "20991231235959Z".toByteArray()))
        val body = der(
            0x30, der(0xa0, der(0x02, byteArrayOf(2))), der(0x02, byteArrayOf(1)), rsaSha256, name, dates, name, key.public.encoded,
        )
        val signature = Signature.getInstance("SHA256withRSA").run { initSign(key.private); update(body); sign() }
        val whole = der(0x30, body, rsaSha256, der(0x03, byteArrayOf(0), signature))
        return CertificateFactory.getInstance("X.509").generateCertificate(whole.inputStream()) as X509Certificate
    }

    private fun der(tag: Int, vararg parts: ByteArray): ByteArray {
        val body = parts.fold(ByteArray(0), ByteArray::plus)
        val size = when {
            body.size < 0x80 -> byteArrayOf(body.size.toByte())
            else -> byteArrayOf(0x82.toByte(), (body.size shr 8).toByte(), body.size.toByte())
        }
        return byteArrayOf(tag.toByte()) + size + body
    }

    private fun hex(text: String) = text.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
