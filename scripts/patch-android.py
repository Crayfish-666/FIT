#!/usr/bin/env python3
"""
Patch Capacitor-generated Android project for flagship native experience:
1. True Edge-to-Edge transparent status bar & navigation bar (zero black bar in Light Mode).
2. Dynamic light/dark system bar icon appearance synchronized via window.AndroidNative.setTheme(isDark).
3. Exact status bar / notch / gesture navigation bar safe-area inset injection (--safe-top / --safe-bottom).
4. Highest supported display refresh rate selection (90Hz / 120Hz / 144Hz) via preferredDisplayModeId.
5. Native Android hardware/gesture Back button bridge (window.__fitHandleBack).
6. Launch theme styles (Light #EEF3FC & Night #000000) and AndroidManifest hardwareAccelerated + adjustResize.
"""

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID_APP = os.path.join(ROOT, "android", "app")

MAIN_ACTIVITY_JAVA = r'''package com.fit.betterexam;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private volatile int safeTopDp = 0;
    private volatile int safeBottomDp = 0;
    private volatile float negotiatedRefreshRate = 60.0f;
    private volatile boolean currentDarkMode = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        configureEdgeToEdge();
        requestHighestRefreshRate();
        installNativeBridge();
        installInsetsListener();
        installBackHandler();
    }

    @Override
    public void onResume() {
        super.onResume();
        requestHighestRefreshRate();
        applySystemBarAppearance(currentDarkMode);
        pushSafeAreaInsetsToWeb();
    }

    private void configureEdgeToEdge() {
        Window window = getWindow();
        if (window == null) return;

        window.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        applySystemBarAppearance(false);
    }

    private void applySystemBarAppearance(final boolean isDark) {
        currentDarkMode = isDark;
        runOnUiThread(() -> {
            Window window = getWindow();
            if (window == null) return;
            View decorView = window.getDecorView();
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(!isDark);
                controller.setAppearanceLightNavigationBars(!isDark);
            }
            int bgColor = isDark ? Color.BLACK : Color.parseColor("#EEF3FC");
            decorView.setBackgroundColor(bgColor);
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().setBackgroundColor(bgColor);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void requestHighestRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            Window window = getWindow();
            if (window == null) return;
            Display display = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display = getDisplay();
            }
            if (display == null) {
                display = getWindowManager().getDefaultDisplay();
            }
            if (display == null) return;

            Display.Mode current = display.getMode();
            Display.Mode[] modes = display.getSupportedModes();
            if (current == null || modes == null || modes.length == 0) return;

            Display.Mode best = current;
            for (Display.Mode m : modes) {
                if (m.getPhysicalWidth() == current.getPhysicalWidth()
                        && m.getPhysicalHeight() == current.getPhysicalHeight()
                        && m.getRefreshRate() > best.getRefreshRate()) {
                    best = m;
                }
            }

            negotiatedRefreshRate = best.getRefreshRate();
            WindowManager.LayoutParams lp = window.getAttributes();
            if (lp.preferredDisplayModeId != best.getModeId()
                    || lp.preferredRefreshRate != best.getRefreshRate()) {
                lp.preferredDisplayModeId = best.getModeId();
                lp.preferredRefreshRate = best.getRefreshRate();
                window.setAttributes(lp);
            }
        } catch (Throwable ignored) {
            // Gracefully ignore OEM display mode restrictions
        }
    }

    private void installInsetsListener() {
        Window window = getWindow();
        if (window == null) return;
        View rootView = findViewById(android.R.id.content);
        if (rootView == null) rootView = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(rootView, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            safeTopDp = Math.round(bars.top / density);
            safeBottomDp = ime.bottom > 0 ? 0 : Math.round(bars.bottom / density);
            view.setPadding(0, 0, 0, ime.bottom);
            pushSafeAreaInsetsToWeb();
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(rootView);
    }

    private void pushSafeAreaInsetsToWeb() {
        runOnUiThread(() -> {
            if (getBridge() == null) return;
            WebView wv = getBridge().getWebView();
            if (wv == null) return;
            String js = "try{"
                + "document.documentElement.style.setProperty('--safe-top','" + safeTopDp + "px');"
                + "document.documentElement.style.setProperty('--safe-bottom','" + safeBottomDp + "px');"
                + "}catch(e){}";
            wv.evaluateJavascript(js, null);
        });
    }

    private void installNativeBridge() {
        if (getBridge() == null) return;
        WebView wv = getBridge().getWebView();
        if (wv == null) return;
        wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        wv.addJavascriptInterface(new AndroidNativeBridge(), "AndroidNative");
    }

    private void installBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) {
                    finish();
                    return;
                }
                WebView wv = getBridge().getWebView();
                wv.evaluateJavascript(
                    "(function(){ return (typeof window.__fitHandleBack === 'function') ? !!window.__fitHandleBack() : false; })()",
                    value -> {
                        if (!"true".equals(value)) {
                            finish();
                        }
                    }
                );
            }
        });
    }

    public class AndroidNativeBridge {
        @JavascriptInterface
        public void setTheme(boolean isDark) {
            applySystemBarAppearance(isDark);
        }

        @JavascriptInterface
        public int getSafeTopDp() {
            return safeTopDp;
        }

        @JavascriptInterface
        public int getSafeBottomDp() {
            return safeBottomDp;
        }

        @JavascriptInterface
        public int getRefreshRate() {
            return Math.round(negotiatedRefreshRate);
        }

        @JavascriptInterface
        public void requestSyncInsets() {
            pushSafeAreaInsetsToWeb();
        }
    }
}
'''

STYLES_LIGHT_XML = '''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="colorPrimary">#2563EB</item>
        <item name="colorPrimaryDark">#EEF3FC</item>
        <item name="colorAccent">#2563EB</item>
        <item name="android:windowBackground">#EEF3FC</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">true</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:windowBackground">#EEF3FC</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">true</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">true</item>
    </style>
</resources>
'''

STYLES_NIGHT_XML = '''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="colorPrimary">#3B82F6</item>
        <item name="colorPrimaryDark">#000000</item>
        <item name="colorAccent">#3B82F6</item>
        <item name="android:windowBackground">#000000</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">false</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:windowBackground">#000000</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">false</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
        <item name="android:windowLightStatusBar">false</item>
    </style>
</resources>
'''


def patch_main_activity():
    target = os.path.join(
        ANDROID_APP, "src", "main", "java", "com", "fit", "betterexam", "MainActivity.java"
    )
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "w", encoding="utf-8") as f:
        f.write(MAIN_ACTIVITY_JAVA.lstrip())
    print(f"Patched {target}")


def inject_style_items(xml, items):
    def repl(match):
        block = match.group(0)
        is_launch = 'name="AppTheme.NoActionBarLaunch"' in block
        for name, val in items:
            if is_launch and name == "android:windowBackground":
                continue
            pat = rf'<item name="{re.escape(name)}">.*?</item>'
            tag = f'<item name="{name}">{val}</item>'
            if re.search(pat, block):
                block = re.sub(pat, tag, block)
            else:
                block = block.replace("</style>", f"        {tag}\n    </style>", 1)
        return block

    return re.sub(r"<style\b[^>]*>.*?</style>", repl, xml, flags=re.S)


def patch_styles():
    res_dir = os.path.join(ANDROID_APP, "src", "main", "res")
    light_path = os.path.join(res_dir, "values", "styles.xml")
    night_path = os.path.join(res_dir, "values-night", "styles.xml")
    os.makedirs(os.path.dirname(light_path), exist_ok=True)
    os.makedirs(os.path.dirname(night_path), exist_ok=True)

    base_xml = open(light_path, "r", encoding="utf-8").read() if os.path.exists(light_path) else STYLES_LIGHT_XML

    light_xml = inject_style_items(base_xml, [
        ("android:windowBackground", "#EEF3FC"),
        ("android:statusBarColor", "@android:color/transparent"),
        ("android:navigationBarColor", "@android:color/transparent"),
        ("android:windowLightStatusBar", "true"),
    ])
    night_xml = inject_style_items(base_xml, [
        ("android:windowBackground", "#000000"),
        ("android:statusBarColor", "@android:color/transparent"),
        ("android:navigationBarColor", "@android:color/transparent"),
        ("android:windowLightStatusBar", "false"),
    ])

    with open(light_path, "w", encoding="utf-8") as f:
        f.write(light_xml)
    with open(night_path, "w", encoding="utf-8") as f:
        f.write(night_xml)
    print(f"Patched {light_path} and {night_path}")


def patch_manifest():
    manifest_path = os.path.join(ANDROID_APP, "src", "main", "AndroidManifest.xml")
    with open(manifest_path, "r", encoding="utf-8") as f:
        xml = f.read()

    if 'android:hardwareAccelerated="true"' not in xml:
        xml = xml.replace("<application", '<application\n        android:hardwareAccelerated="true"', 1)

    if "android:windowSoftInputMode=" in xml:
        xml = re.sub(
            r'android:windowSoftInputMode="[^"]+"',
            'android:windowSoftInputMode="adjustResize"',
            xml,
            count=1,
        )
    else:
        xml = xml.replace(
            'android:name=".MainActivity"',
            'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"',
            1,
        )

    with open(manifest_path, "w", encoding="utf-8") as f:
        f.write(xml)
    print(f"Patched {manifest_path}")


def main():
    patch_main_activity()
    patch_styles()
    patch_manifest()


if __name__ == "__main__":
    main()
