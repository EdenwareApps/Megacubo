package tv.megacubo.app;

import com.getcapacitor.BridgeActivity;
import android.util.Log;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.Handler;
import tv.megacubo.pip.PIPPlugin;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";
    private Runnable onUserLeaveHintCallback;
    private boolean isInPipMode = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must be registered before the bridge is created in super.onCreate()
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(HubCheckoutPlugin.class);
        super.onCreate(savedInstanceState);
    }

    public void setOnUserLeaveHintCallback(Runnable callback) {
        this.onUserLeaveHintCallback = callback;
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Only call callback if not already in PiP to prevent multiple entries
        boolean isInPipMode = isInPictureInPictureMode();
        if (onUserLeaveHintCallback != null && !isInPipMode) {
            Log.d(TAG, "onUserLeaveHint: Calling callback");
            onUserLeaveHintCallback.run();
        } else if (isInPipMode) {
            Log.d(TAG, "onUserLeaveHint: Already in PiP, skipping callback");
        }
    }

    @Override
    public void onPause() {
        super.onPause();
    }
    
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
    }
    
    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        this.isInPipMode = isInPictureInPictureMode;
        Log.d(TAG, "onPictureInPictureModeChanged: isInPip=" + isInPictureInPictureMode);
        
        if (!isInPictureInPictureMode) {
            // PiP was exited - activity should be fully visible now
            Log.d(TAG, "PiP mode exited, activity is now fullscreen");
        }
    }
}
