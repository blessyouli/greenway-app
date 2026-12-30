package cn.blessyou.greenway;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;

/**
 * 保存到系统相册（MediaStore）。图片进 Pictures/Greenway，视频进 Movies/Greenway。
 * Android 10(API29)+ 使用分区存储，无需写存储权限。
 */
@CapacitorPlugin(name = "Gallery")
public class GalleryPlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        String b64 = call.getString("base64");
        String mime = call.getString("mime", "image/png");
        String name = call.getString("name", "greenway");
        if (b64 == null || b64.isEmpty()) { call.reject("no data"); return; }

        byte[] data;
        try { data = Base64.decode(b64, Base64.DEFAULT); }
        catch (Exception e) { call.reject("bad base64"); return; }

        boolean isVideo = mime != null && mime.startsWith("video");
        Context ctx = getContext();

        ContentValues cv = new ContentValues();
        cv.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        cv.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        String rel = isVideo ? "Movies/Greenway" : "Pictures/Greenway";
        boolean scoped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        if (scoped) {
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
            cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
        }
        Uri collection = isVideo
            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;

        OutputStream os = null;
        Uri uri = null;
        try {
            uri = ctx.getContentResolver().insert(collection, cv);
            if (uri == null) { call.reject("insert failed"); return; }
            os = ctx.getContentResolver().openOutputStream(uri);
            if (os == null) { call.reject("open stream failed"); return; }
            os.write(data);
            os.flush();
            os.close();
            os = null;
            if (scoped) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                ctx.getContentResolver().update(uri, done, null, null);
            }
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("saved", true);
            call.resolve(ret);
        } catch (Exception e) {
            if (os != null) { try { os.close(); } catch (Exception ignored) {} }
            call.reject("save failed: " + e.getMessage());
        }
    }
}
