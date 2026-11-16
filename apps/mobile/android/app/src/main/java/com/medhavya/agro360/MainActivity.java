package com.medhavya.agro360;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.medhavya.agro360.wake.AgroWakePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AgroWakePlugin.class); // local plugin (not an npm package): must be registered before super.onCreate
        super.onCreate(savedInstanceState);
    }
}
