package com.aetheros.simulator;

public class KeyboardInsetsTest {
    private static void check(int window, int top, int host, int ime, int expected) {
        int actual = KeyboardInsets.bottomOverlap(window, top, host, ime);
        if (expected != actual) throw new AssertionError("Expected " + expected + "px, got " + actual + "px");
    }

    public static void main(String[] args) {
        // The system can resize the host before or after delivering the IME.
        // The WebView bottom stays on the keyboard throughout either sequence.
        for (int hostHeight : new int[] { 850, 780, 530, 530, 650, 850 }) {
            check(850, 0, hostHeight, 320, hostHeight - 530);
        }
        check(850, 0, 500, 320, 0);       // The system already made more room.
        check(850, 24, 802, 320, 296);    // Preserve status/navigation offsets.
        check(850, 24, 802, 360, 336);    // Input method candidate row opens.
        check(530, 0, 530, 210, 210);     // Rotated or split-screen window.
        check(850, 0, 850, 0, 0);         // Keyboard hidden or floating.
        check(530, 0, 0, 320, 0);         // First inset precedes layout.
        check(530, 0, 530, 850, 0);       // Stale inset from before rotation.
    }
}
