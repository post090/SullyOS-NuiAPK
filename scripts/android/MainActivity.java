package com.aetheros.simulator;

import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.capacitorjs.plugins.statusbar.StatusBar;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        bridgeBuilder.setRouteProcessor(new ChannelAssetRoutes(getAssets()));
        registerPlugin(CallAudioRoutePlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void load() {
        // BridgeActivity has installed its layout. Set the final window insets
        // before it starts loading the page, so the welcome screen cannot jump.
        StatusBar statusBar = new StatusBar(this);
        statusBar.setOverlaysWebView(true);
        statusBar.hide();
        statusBar.setStyle("DARK");
        int softInputMode = getWindow().getAttributes().softInputMode;
        getWindow().setSoftInputMode((softInputMode & ~WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST)
            | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        super.load();
        ViewGroup content = findViewById(android.R.id.content);
        View page = content.getChildAt(0);
        int[] location = new int[2];
        int baseBottom = page.getPaddingBottom();
        int ime = WindowInsetsCompat.Type.ime();
        // Keep the host match_parent. Its outer bounds stay independent of the
        // padding that sizes the WebView inside it, including under adjustResize.
        ViewCompat.setOnApplyWindowInsetsListener(page, (view, insets) -> {
            WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(view);
            int imeBottom = (rootInsets != null ? rootInsets : insets).getInsets(ime).bottom;
            view.getLocationInWindow(location);
            int bottom = baseBottom + KeyboardInsets.bottomOverlap(
                view.getRootView().getHeight(), location[1], view.getHeight(), imeBottom);
            if (view.getPaddingBottom() != bottom) {
                view.setPadding(view.getPaddingLeft(), view.getPaddingTop(), view.getPaddingRight(), bottom);
            }
            // A newer WebView also handles IME insets. Forward the other inset
            // types (cutout, system bars) and explicitly clear only the handled IME.
            return ViewCompat.onApplyWindowInsets(view, new WindowInsetsCompat.Builder(insets)
                .setInsets(ime, Insets.NONE).setVisible(ime, false).build());
        });
        page.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (top != oldTop || bottom != oldBottom) ViewCompat.requestApplyInsets(view);
        });
        ViewCompat.requestApplyInsets(page);
    }

    @Override
    public void onResume() {
        super.onResume();
        // The focused field can disappear or the IME can close while we are away.
        ViewCompat.requestApplyInsets(getWindow().getDecorView());
    }
}
