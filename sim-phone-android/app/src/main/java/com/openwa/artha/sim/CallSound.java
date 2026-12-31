package com.openwa.artha.sim;

import android.annotation.SuppressLint;
import android.app.Application;
import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.os.Looper;
import android.os.Process;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.FileReader;
import java.io.IOException;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The call sound helper. Android lets no ordinary app into the sound of a SIM call, but it does let in the user
 * that USB debugging runs as. So this one class is started from a computer (see start-call-sound.cmd) and runs
 * outside the app, as that user, until the phone restarts. CallVoice in the app is the other end.
 *
 * <p>It listens on {@link #PORT} of the phone itself (Android refuses a local socket between the two), one connection
 * per call, in frames of [type 1][length 2][data]. Sound is 8 kHz mu-law. In: SOUND to say, CLEAR what is not said yet, MARK. Out: SOUND of the other side, MARK once everything
 * before it was said. The connection closes when the call is over.
 */
@SuppressLint({"PrivateApi", "DiscouragedPrivateApi", "BlockedPrivateApi", "SoonBlockedPrivateApi", "MissingPermission"})
public final class CallSound {
    static final int PORT = 47123;
    static final int SOUND = 1;
    static final int CLEAR = 2;
    static final int MARK = 3;

    private static final int RATE = 8000;
    private static final int STEP = RATE / 50; // 20 ms

    private static AudioManager audio;
    /** Without a call: a silent speaker and no microphone, to try the way of the sound. */
    private static boolean dry;

    private CallSound() {}

    public static void main(String[] args) throws Exception {
        dry = args.length > 0 && args[0].equals("dry");
        Context context = shellContext();
        Constructor<AudioManager> constructor = AudioManager.class.getDeclaredConstructor(Context.class);
        constructor.setAccessible(true);
        audio = constructor.newInstance(context);
        if (!dry && !(Boolean) ask("isPstnCallAudioInterceptable")) {
            System.out.println("NOT POSSIBLE: this phone keeps the sound of calls to itself");
            System.exit(1);
        }
        int appUid = context.getPackageManager().getPackageUid(BuildConfig.APPLICATION_ID, 0);
        ServerSocket server = new ServerSocket(PORT, 5, InetAddress.getLoopbackAddress()); // fails when it already runs
        System.out.println("READY: Artha can talk on the calls of this phone");
        while (true) {
            Socket socket = server.accept();
            // Every app on the phone can connect; only Artha SIM may listen to calls.
            if (ownerOf(socket.getPort()) != appUid) {
                socket.close();
                continue;
            }
            Thread call = new Thread(() -> {
                try {
                    serve(socket);
                } catch (Exception e) {
                    System.out.println("call: " + e);
                } finally {
                    close(socket);
                }
            });
            call.start();
        }
    }

    /** The user (every app is one) whose end of the connection to us has this port, or -1. */
    private static int ownerOf(int port) throws IOException {
        String from = String.format(":%04X", port);
        String to = String.format(":%04X", PORT);
        int owner = -1;
        for (String table : new String[] {"/proc/net/tcp", "/proc/net/tcp6"}) {
            try (BufferedReader rows = new BufferedReader(new FileReader(table))) {
                for (String row; (row = rows.readLine()) != null; ) {
                    String[] cells = row.trim().split("\\s+"); // number, local address, remote address, ..., user
                    if (!cells[1].endsWith(from) || !cells[2].endsWith(to)) continue;
                    int uid = Integer.parseInt(cells[7]);
                    if (owner != -1 && owner != uid) return -1;
                    owner = uid;
                }
            }
        }
        return owner;
    }

    /** This process has no app of its own, which the sound classes ask for; it gets one that is the shell. */
    private static Context shellContext() throws Exception {
        Looper.prepareMainLooper();
        Class<?> type = Class.forName("android.app.ActivityThread");
        Constructor<?> constructor = type.getDeclaredConstructor();
        constructor.setAccessible(true);
        Object thread = constructor.newInstance();
        set(type, "sCurrentActivityThread", null, thread);
        set(type, "mSystemThread", thread, true);
        Context context = new ShellContext((Context) type.getDeclaredMethod("getSystemContext").invoke(thread));
        Application app = new Application();
        set(ContextWrapper.class, "mBase", app, context);
        set(type, "mInitialApplication", thread, app);
        return context;
    }

    private static void set(Class<?> type, String field, Object on, Object value) throws Exception {
        Field f = type.getDeclaredField(field);
        f.setAccessible(true);
        f.set(on, value);
    }

    private static final class ShellContext extends ContextWrapper {
        private static final String SHELL = "com.android.shell";

        ShellContext(Context base) {
            super(base);
        }

        @Override
        public String getPackageName() {
            return SHELL;
        }

        @Override
        public String getOpPackageName() {
            return SHELL;
        }

        @Override
        public Context getApplicationContext() {
            return this;
        }

        @SuppressLint("NewApi") // only Android 12 and newer ask for it
        @Override
        public AttributionSource getAttributionSource() {
            return new AttributionSource.Builder(Process.myUid()).setPackageName(SHELL).build();
        }
    }

    /** Calls a method of AudioManager that Android keeps out of its public list. */
    private static Object ask(String method, Object... args) throws Exception {
        for (Method m : AudioManager.class.getDeclaredMethods()) {
            if (!m.getName().equals(method) || m.getParameterCount() != args.length) continue;
            m.setAccessible(true);
            try {
                return m.invoke(audio, args);
            } catch (InvocationTargetException e) {
                throw new Exception(e.getCause());
            }
        }
        throw new Exception("this phone has no " + method);
    }

    private static boolean inCall() {
        return dry || audio.getMode() == AudioManager.MODE_IN_CALL;
    }

    private static AudioFormat format(int channels) {
        return new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE)
                .setChannelMask(channels)
                .build();
    }

    private static AudioTrack speaker() throws Exception {
        AudioFormat format = format(AudioFormat.CHANNEL_OUT_MONO);
        if (!dry) return (AudioTrack) ask("getCallUplinkInjectionAudioTrack", format);
        AudioAttributes media = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build();
        AudioTrack track = new AudioTrack.Builder().setAudioFormat(format).setAudioAttributes(media).build();
        track.setVolume(0);
        return track;
    }

    private static void serve(Socket socket) throws Exception {
        DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        DataOutputStream out = new DataOutputStream(new BufferedOutputStream(socket.getOutputStream()));
        // The app connects without a word to ask whether the helper runs; the sound is touched for a call only.
        in.mark(1);
        if (in.read() < 0) return;
        in.reset();

        AudioTrack track = speaker();
        AudioRecord record = dry
                ? null
                : (AudioRecord) ask("getCallDownlinkExtractionAudioRecord", format(AudioFormat.CHANNEL_IN_MONO));
        ConcurrentLinkedQueue<byte[]> toSay = new ConcurrentLinkedQueue<>(); // [type][data]
        AtomicBoolean open = new AtomicBoolean(true);
        Thread speak = part("speak", open, socket, () -> speak(track, toSay, out, open));
        Thread hear = part("hear", open, socket, () -> hear(record, out, open));
        try {
            while (open.get()) {
                int type = in.readUnsignedByte();
                byte[] item = new byte[1 + in.readUnsignedShort()];
                item[0] = (byte) type;
                in.readFully(item, 1, item.length - 1);
                if (type == CLEAR) clear(toSay, out);
                else toSay.add(item);
            }
        } catch (IOException e) {
            // The app hung up, or the call is over.
        }
        open.set(false);
        speak.join(2000);
        hear.join(2000);
        track.release();
        if (record != null) record.release();
    }

    /** Drops what is not said yet. Its marks are answered, or the server would wait for them. */
    private static void clear(ConcurrentLinkedQueue<byte[]> toSay, DataOutputStream out) throws IOException {
        List<byte[]> marks = new ArrayList<>();
        for (byte[] item; (item = toSay.poll()) != null; ) if (item[0] == MARK) marks.add(item);
        for (byte[] mark : marks) send(out, MARK, Arrays.copyOfRange(mark, 1, mark.length), mark.length - 1);
    }

    private interface Work {
        void run() throws Exception;
    }

    private static Thread part(String name, AtomicBoolean open, Socket socket, Work work) {
        Thread thread = new Thread(() -> {
            try {
                work.run();
            } catch (Exception e) {
                if (open.get()) System.out.println(name + ": " + e);
            }
            open.set(false);
            close(socket);
        }, name);
        thread.start();
        return thread;
    }

    private static void speak(AudioTrack track, ConcurrentLinkedQueue<byte[]> toSay, DataOutputStream out, AtomicBoolean open)
            throws IOException {
        ConcurrentLinkedQueue<Object[]> marks = new ConcurrentLinkedQueue<>(); // the frame it is reached at, its name
        short[] pcm = new short[STEP];
        byte[] item = null;
        int at = 0;
        long written = 0;
        track.play();
        while (open.get() && inCall()) {
            Arrays.fill(pcm, (short) 0); // silence between sentences keeps the line open
            for (int i = 0; i < STEP; ) {
                if (item == null || at >= item.length) {
                    item = toSay.poll();
                    at = 1;
                    if (item == null) break;
                    if (item[0] == MARK) {
                        marks.add(new Object[] {written + i, Arrays.copyOfRange(item, 1, item.length)});
                        item = null;
                    }
                    continue;
                }
                pcm[i++] = toLinear(item[at++]);
            }
            int n = track.write(pcm, 0, STEP);
            if (n < 0) throw new IOException("Android stopped it: " + n);
            written += n;
            long said = track.getPlaybackHeadPosition() & 0xffffffffL;
            for (Object[] mark; (mark = marks.peek()) != null && (long) mark[0] <= said; marks.poll()) {
                byte[] name = (byte[]) mark[1];
                send(out, MARK, name, name.length);
            }
        }
    }

    private static void hear(AudioRecord record, DataOutputStream out, AtomicBoolean open) throws Exception {
        short[] pcm = new short[STEP * 2];
        byte[] mulaw = new byte[pcm.length];
        if (record != null) record.startRecording();
        while (open.get() && inCall()) {
            int n = pcm.length;
            if (record == null) Thread.sleep(1000L * n / RATE);
            else n = record.read(pcm, 0, n);
            if (n <= 0) throw new IOException("Android stopped it: " + n);
            for (int i = 0; i < n; i++) mulaw[i] = toMulaw(pcm[i]);
            send(out, SOUND, mulaw, n);
        }
    }

    private static void send(DataOutputStream out, int type, byte[] data, int length) throws IOException {
        synchronized (out) {
            out.writeByte(type);
            out.writeShort(length);
            out.write(data, 0, length);
            out.flush();
        }
    }

    private static void close(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // already closed
        }
    }

    // G.711 mu-law, the sound format of phone lines and of Artha's server.

    static short toLinear(byte b) {
        int u = ~b & 0xff;
        int m = ((((u & 15) << 3) + 0x84) << ((u >> 4) & 7)) - 0x84;
        return (short) ((u & 0x80) != 0 ? -m : m);
    }

    static byte toMulaw(short v) {
        int sign = v < 0 ? 0x80 : 0;
        int s = Math.min(Math.abs((int) v), 32635) + 0x84;
        int e = 7;
        for (int mask = 0x4000; (s & mask) == 0 && e > 0; mask >>= 1) e--;
        return (byte) ~(sign | (e << 4) | ((s >> (e + 3)) & 15));
    }
}
