package com.openwa.artha.sim;

/** Runs inside Shizuku's process, as the debugging user: see Shizu.kt. */
interface IShell {
    /** Shizuku calls this one to end the service; the number is the one Shizuku expects. */
    void destroy() = 16777114;

    /** The command's output, at most 4,000 characters. */
    String run(String command) = 1;
}
