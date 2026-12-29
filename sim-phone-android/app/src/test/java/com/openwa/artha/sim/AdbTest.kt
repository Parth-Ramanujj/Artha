package com.openwa.artha.sim

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.fail
import org.junit.Test
import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.math.BigInteger
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import javax.crypto.Cipher
import kotlin.concurrent.thread

/** The phone's side is played by a small stand-in; the real one is tried by hand (see README.md). */
class AdbTest {
    private val key = Adb.newKey()
    private val public = key.public as RSAPublicKey

    private fun say(out: OutputStream, name: String, arg0: Int, arg1: Int, data: ByteArray = ByteArray(0)) {
        val command = ByteBuffer.wrap(name.toByteArray()).order(ByteOrder.LITTLE_ENDIAN).getInt()
        val head = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN)
        head.putInt(command).putInt(arg0).putInt(arg1).putInt(data.size).putInt(0).putInt(command.inv())
        out.write(head.array() + data)
    }

    private fun hear(input: DataInputStream): Triple<String, Int, ByteArray> {
        val head = ByteArray(24).also(input::readFully)
        val numbers = ByteBuffer.wrap(head).order(ByteOrder.LITTLE_ENDIAN)
        return Triple(String(head, 0, 4), numbers.getInt(4), ByteArray(numbers.getInt(12)).also(input::readFully))
    }

    @Test
    fun `signs in, asks to be allowed, runs the command and returns what it printed`() {
        val heard = mutableListOf<Triple<String, Int, ByteArray>>()
        val token = ByteArray(20) { it.toByte() }
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            val phone = thread {
                server.accept().use { socket ->
                    val input = DataInputStream(socket.getInputStream())
                    val out = socket.getOutputStream()
                    heard += hear(input)
                    say(out, "AUTH", 1, 0, token)
                    heard += hear(input)
                    say(out, "AUTH", 1, 0, token)
                    heard += hear(input)
                    say(out, "CNXN", 0x01000001, 4096, "device::".toByteArray())
                    heard += hear(input)
                    say(out, "OKAY", 7, 1)
                    for (part in listOf("REA", "DY")) {
                        say(out, "WRTE", 7, 1, part.toByteArray())
                        heard += hear(input)
                    }
                    say(out, "CLSE", 7, 1)
                }
            }
            var letIn = 0
            assertEquals("READY", Adb.run(server.localPort, key, "id") { letIn++ })
            assertEquals(1, letIn)
            phone.join()
        }
        assertEquals(listOf("CNXN", "AUTH", "AUTH", "OPEN", "OKAY", "OKAY"), heard.map { it.first })
        assertEquals("shell:id\u0000", String(heard[3].third))
        // What Android does with the signature: open it with the public key and look for the hash it sent.
        val opened = Cipher.getInstance("RSA/ECB/PKCS1Padding").run { init(Cipher.DECRYPT_MODE, public); doFinal(heard[1].third) }
        assertArrayEquals(token, opened.takeLast(20).toByteArray())
        assertEquals("${Adb.publicKey(public)} artha-sim@phone\u0000", String(heard[2].third))
    }

    @Test
    fun `anything else on the port is refused`() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            thread { server.accept().use { it.getOutputStream().write(ByteArray(64) { 'x'.code.toByte() }) } }
            assertThrows(IOException::class.java) { Adb.run(server.localPort, key, "id") { fail("let in") } }
        }
    }

    @Test
    fun `writes the key the way Android reads it`() {
        val bytes = ByteBuffer.wrap(Base64.getDecoder().decode(Adb.publicKey(public))).order(ByteOrder.LITTLE_ENDIAN)
        fun number(at: Int) = BigInteger(1, bytes.array().copyOfRange(at, at + 256).reversedArray())
        assertEquals(524, bytes.capacity())
        assertEquals(64, bytes.getInt(0))
        assertEquals(-1, public.modulus.toInt() * bytes.getInt(4))
        assertEquals(public.modulus, number(8))
        assertEquals(BigInteger.ONE.shiftLeft(4096).mod(public.modulus), number(264))
        assertEquals(65537, bytes.getInt(520))
    }

    @Test
    fun `keeps the key, and its certificate holds the same one`() {
        val loaded = Adb.load(Adb.save(key))
        assertEquals(key.public, loaded.public)
        val certificate = Adb.certificate(loaded)
        certificate.verify(key.public)
        certificate.checkValidity()
        assertEquals(key.public, certificate.publicKey)
    }
}
