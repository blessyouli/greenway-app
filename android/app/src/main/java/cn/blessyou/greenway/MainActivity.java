package cn.blessyou.greenway;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 注册本地自定义插件：硬件计步
        try {
            if (this.bridge != null) {
                this.bridge.getPluginManager().registerPlugin(new PedometerPlugin());
                this.bridge.getPluginManager().registerPlugin(new GalleryPlugin());
            }
        } catch (Exception ignored) {
        }
    }
}
