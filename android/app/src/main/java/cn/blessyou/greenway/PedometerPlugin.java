package cn.blessyou.greenway;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 硬件计步插件（Android TYPE_STEP_COUNTER）。
 * 步数由系统硬件维护，应用关闭/锁屏仍累计；重开后可读取当天总数。
 * 通过 SharedPreferences 持久化“当天零点基线”，从而得到今日步数与跨天结转。
 */
@CapacitorPlugin(
    name = "Pedometer",
    permissions = {
        @Permission(alias = "activity", strings = { Manifest.permission.ACTIVITY_RECOGNITION })
    }
)
public class PedometerPlugin extends Plugin implements SensorEventListener {

    private static final String PREFS = "pedometer_prefs";
    private static final String K_DAY = "day";
    private static final String K_BASELINE = "baseline";
    private static final String K_RAW = "lastRaw";

    private SensorManager sensorManager;
    private Sensor stepCounter;
    private SharedPreferences sp;
    private boolean registered = false;

    private String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    @Override
    public void load() {
        sp = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            stepCounter = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER);
        }
    }

    private void ensureRegistered() {
        if (stepCounter == null || registered) return;
        if (!getActivity().getPackageManager().hasSystemFeature("android.hardware.sensor.stepcounter")) {
            // 仍可尝试注册；部分设备 feature 未声明但可用
        }
        sensorManager.registerListener(this, stepCounter, SensorManager.SENSOR_DELAY_NORMAL);
        registered = true;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        boolean ok = stepCounter != null;
        JSObject ret = new JSObject();
        ret.put("available", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (hasPermission("activity")) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        saveCall(call);
        requestPermissionForAlias("activity", call, "activityPermResult");
    }

    @PermissionCallback
    private void activityPermResult(PluginCall call) {
        boolean granted = hasPermission("activity");
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        if (granted) {
            ensureRegistered();
        }
        resolveCall(call, ret);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (stepCounter == null) {
            call.reject("no step counter sensor");
            return;
        }
        if (!hasPermission("activity")) {
            call.reject("permission_denied");
            return;
        }
        ensureRegistered();
        call.resolve(readToday());
    }

    @PluginMethod
    public void getToday(PluginCall call) {
        if (stepCounter != null && hasPermission("activity")) ensureRegistered();
        call.resolve(readToday());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (registered && sensorManager != null) {
            sensorManager.unregisterListener(this);
            registered = false;
        }
        call.resolve();
    }

    /** 读取今日步数（含跨天结转），全部持久化。 */
    private JSObject readToday() {
        JSObject ret = new JSObject();
        String day = today();
        String prevDay = sp.getString(K_DAY, "");
        long baseline = sp.getLong(K_BASELINE, 0L);
        long lastRaw = sp.getLong(K_RAW, 0L);

        long steps;
        if (!day.equals(prevDay)) {
            // 结转到新的一天：把“上一天最终值”算出来（基于上次记录的 raw）
            long prevSteps = Math.max(0L, lastRaw - baseline);
            baseline = lastRaw;
            SharedPreferences.Editor ed = sp.edit();
            ed.putString(K_DAY, day);
            ed.putLong(K_BASELINE, baseline);
            ed.apply();
            ret.put("prevDay", prevDay);
            ret.put("prevSteps", prevSteps);
        } else {
            ret.put("prevDay", "");
            ret.put("prevSteps", 0L);
        }

        if (lastRaw < baseline) {
            // 设备重启导致计数器归零
            baseline = 0L;
            sp.edit().putLong(K_BASELINE, baseline).apply();
        }
        steps = Math.max(0L, lastRaw - baseline);

        ret.put("available", stepCounter != null);
        ret.put("granted", hasPermission("activity"));
        ret.put("day", day);
        ret.put("raw", lastRaw);
        ret.put("steps", steps);
        return ret;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() == Sensor.TYPE_STEP_COUNTER) {
            long raw = (long) event.values[0];
            if (raw <= 0) return;
            String day = today();
            String pday = sp.getString(K_DAY, "");
            long baseline = sp.getLong(K_BASELINE, 0L);
            if (!day.equals(pday)) {
                baseline = sp.getLong(K_RAW, 0L); // 结转基线为旧的最后值
                sp.edit().putString(K_DAY, day).putLong(K_BASELINE, baseline).apply();
            }
            if (raw < baseline) {
                baseline = 0L;
                sp.edit().putLong(K_BASELINE, baseline).apply();
            }
            long steps = Math.max(0L, raw - baseline);
            sp.edit().putLong(K_RAW, raw).apply();
            JSObject payload = new JSObject();
            payload.put("steps", steps);
            payload.put("raw", raw);
            payload.put("day", day);
            notifyListeners("step", payload);
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}
}
