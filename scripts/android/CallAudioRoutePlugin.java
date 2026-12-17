package com.aetheros.simulator;

import android.content.Context;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "CallAudioRoute")
public class CallAudioRoutePlugin extends Plugin {
    private Session session;

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < 31) {
            call.resolve(new JSObject().put("supported", false));
            return;
        }
        if (session == null) session = new Session();
        call.resolve(session.snapshot());
    }

    @PluginMethod
    public void select(PluginCall call) {
        if (session == null || Build.VERSION.SDK_INT < 31) {
            call.reject("通话已结束");
            return;
        }
        int id = call.getInt("id", -1);
        if (id == 0) {
            session.release();
            call.resolve(session.snapshot());
            return;
        }
        for (AudioDeviceInfo device : session.audio.getAvailableCommunicationDevices()) {
            if (device.getId() != id) continue;
            if (!session.selected) session.audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if (!session.audio.setCommunicationDevice(device)) {
                session.release();
                call.reject("系统未接受声音切换");
                return;
            }
            session.selected = true;
            call.resolve(session.snapshot());
            return;
        }
        call.reject("设备已断开");
    }

    @PluginMethod
    public void stop(PluginCall call) {
        closeSession();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        closeSession();
    }

    private void closeSession() {
        if (Build.VERSION.SDK_INT >= 31 && session != null) {
            session.close();
            session = null;
        }
    }

    @RequiresApi(31)
    private final class Session extends AudioDeviceCallback {
        final AudioManager audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        boolean selected;
        private final AudioManager.OnCommunicationDeviceChangedListener listener = device -> changed();

        Session() {
            audio.registerAudioDeviceCallback(this, null);
            audio.addOnCommunicationDeviceChangedListener(getContext().getMainExecutor(), listener);
        }

        void release() {
            if (selected) audio.clearCommunicationDevice();
            selected = false;
            audio.setMode(AudioManager.MODE_NORMAL);
        }

        void close() {
            audio.removeOnCommunicationDeviceChangedListener(listener);
            audio.unregisterAudioDeviceCallback(this);
            if (selected) release();
        }

        private void changed() {
            if (session == this) notifyListeners("changed", snapshot());
        }

        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] devices) { changed(); }
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] devices) { changed(); }

        JSObject snapshot() {
            AudioDeviceInfo current = audio.getCommunicationDevice();
            JSArray devices = new JSArray();
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                String label;
                switch (device.getType()) {
                    case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE: label = "听筒"; break;
                    case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: label = "扬声器"; break;
                    case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
                    case AudioDeviceInfo.TYPE_BLE_HEADSET:
                    case AudioDeviceInfo.TYPE_BLE_SPEAKER: label = "蓝牙"; break;
                    default: label = "外接设备";
                }
                devices.put(new JSObject().put("id",device.getId()).put("label",label));
            }
            return new JSObject().put("supported",true).put("devices",devices)
                .put("selected",selected).put("current",current == null ? -1 : current.getId());
        }
    }
}
