# Started by name from outside the app: see start-call-sound.cmd.
-keep class com.openwa.artha.sim.CallSound { public static void main(java.lang.String[]); }
# Made by name inside Shizuku's process: see Shizu.kt.
-keep class com.openwa.artha.sim.ShellService { <init>(...); }
