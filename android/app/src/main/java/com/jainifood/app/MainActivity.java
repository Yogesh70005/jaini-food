package com.jainifood.app;

import android.app.Activity;
import android.content.Intent;
import android.content.ComponentName;
import android.content.ActivityNotFoundException;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;

import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

public final class MainActivity extends Activity {
    private static final Uri START_URL = Uri.parse("https://jaini-food.onrender.com/");
    private CustomTabsServiceConnection serviceConnection;
    private boolean serviceBound;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String browserPackage = CustomTabsClient.getPackageName(this, null);
        if (browserPackage == null) {
            launchBrowserFallback();
            return;
        }

        serviceConnection = new CustomTabsServiceConnection() {
            @Override
            public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
                client.warmup(0L);
                CustomTabsSession session = client.newSession(new CustomTabsCallback());
                if (session == null) {
                    launchBrowserFallback();
                    return;
                }

                try {
                    new TrustedWebActivityIntentBuilder(START_URL)
                            .setToolbarColor(Color.rgb(18, 55, 42))
                            .build(session)
                            .launchTrustedWebActivity(MainActivity.this);
                    finish();
                } catch (ActivityNotFoundException error) {
                    launchBrowserFallback();
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
            }
        };

        serviceBound = CustomTabsClient.bindCustomTabsService(this, browserPackage, serviceConnection);
        if (!serviceBound) {
            serviceConnection = null;
            launchBrowserFallback();
        }
    }

    private void launchBrowserFallback() {
        try {
            new CustomTabsIntent.Builder()
                    .setToolbarColor(Color.rgb(18, 55, 42))
                    .setShowTitle(false)
                    .build()
                    .launchUrl(this, START_URL);
        } catch (ActivityNotFoundException error) {
            startActivity(new Intent(Intent.ACTION_VIEW, START_URL));
        }
        finish();
    }

    @Override
    protected void onDestroy() {
        if (serviceBound && serviceConnection != null) {
            unbindService(serviceConnection);
            serviceBound = false;
            serviceConnection = null;
        }
        super.onDestroy();
    }
}
