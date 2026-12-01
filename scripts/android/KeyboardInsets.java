package com.aetheros.simulator;

final class KeyboardInsets {
    private KeyboardInsets() {}

    static int bottomOverlap(int windowHeight, int hostTop, int hostHeight, int imeBottom) {
        if (windowHeight <= 0 || hostHeight <= 0 || imeBottom <= 0 || imeBottom > windowHeight) return 0;
        int keyboardTop = windowHeight - imeBottom;
        return Math.max(0, Math.min(hostHeight, hostTop + hostHeight - keyboardTop));
    }
}
