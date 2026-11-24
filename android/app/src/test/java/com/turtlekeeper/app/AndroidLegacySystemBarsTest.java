package com.turtlekeeper.app;

import static org.junit.Assert.*;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.view.View;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

/** Android 8.1 has light navigation icons, but no navigation divider API. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 27)
public class AndroidLegacySystemBarsTest {
    @Test public void themeChangesOnAndroid81KeepSafeInsetsWithoutNewerWindowApis() {
        try (ActivityController<Activity> controller = Robolectric.buildActivity(Activity.class).setup()) {
            Activity activity = controller.get();
            View container = new View(activity);
            container.setPadding(8, 24, 8, 48);
            for (boolean dark : new boolean[] { false, true, false }) {
                int background = Color.parseColor(dark ? "#1c1c1e" : "#fbfaf7");
                AndroidWindowPlugin.applySystemBarStyle(activity.getWindow(), container, dark, background);
                assertEquals(Color.TRANSPARENT, activity.getWindow().getStatusBarColor());
                assertEquals(Color.TRANSPARENT, activity.getWindow().getNavigationBarColor());
                assertEquals(background, ((ColorDrawable) container.getBackground()).getColor());
                assertEquals(24, container.getPaddingTop());
                assertEquals(48, container.getPaddingBottom());
            }
        }
    }
}
