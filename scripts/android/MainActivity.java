package com.aetheros.simulator;

import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.capacitorjs.plugins.statusbar.StatusBar;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        bridgeBuilder.setRouteProcessor(new ChannelAssetRoutes(getAssets()));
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
        super.load();
        ViewGroup content = findViewById(android.R.id.content);
        View page = content.getChildAt(0);
        int[] location = new int[2];
        // The IME animation may end after the focused WebView input has been removed.
        // Size from settled window insets as well as layout changes, including on resume.
        ViewCompat.setOnApplyWindowInsetsListener(page, (view, insets) -> {
            fitKeyboard(content, page, insets, location);
            return ViewCompat.onApplyWindowInsets(view, insets);
        });
        content.getViewTreeObserver().addOnGlobalLayoutListener(() ->
            fitKeyboard(content, page, ViewCompat.getRootWindowInsets(content), location));
        ViewCompat.requestApplyInsets(page);
    }

    private void fitKeyboard(ViewGroup content, View page, WindowInsetsCompat insets, int[] location) {
        if (insets == null || content.getHeight() == 0) return;
        int height = ViewGroup.LayoutParams.MATCH_PARENT;
        if (insets.isVisible(WindowInsetsCompat.Type.ime())) {
            content.getLocationInWindow(location);
            int available = content.getRootView().getHeight() - location[1]
                - insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            if (available > 0 && available < content.getHeight()) height = available;
        }
        ViewGroup.LayoutParams params = page.getLayoutParams();
        if (params.height != height) {
            params.height = height;
            page.setLayoutParams(params);
        }
    }
}
