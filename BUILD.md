# 臻慧徒步 · 原生 APK 打包指南（Capacitor，离线内置版）

本工程把网页**离线内置**进 App（`www/` 目录），**不联网也能打开界面**；账号登录、线路同步、地图瓦片等仍需联网访问 `https://blessyou.net.cn`。App 图标已换成你的印章 logo。

## 你需要准备（一次性）
1. 安装 **Android Studio**（自带 JDK 17 与 Android SDK）：https://developer.android.com/studio
2. 安装 **Node.js ≥18**（本机已有 v22）

## 打包调试版（先测）
在本 `greenway-app` 目录，终端执行：
```bash
npm install
npx cap sync android
npx cap open android
```
Android Studio 里等 Gradle 同步完成 → **Build → Build APK(s)** → 取 `android/app/build/outputs/apk/debug/app-debug.apk`，传手机安装。

## 出正式签名版 APK（可长期升级安装）
1. 生成密钥（只需一次，务必自己保存好，丢了无法升级覆盖安装）：
   Android Studio 菜单 **Build → Generate Signed Bundle / APK → APK → Next → Create new…**
   - 选择保存路径，如 `greenway.keystore`
   - Key store password / Alias（如 `greenway`）/ Key password 自己设并**记牢**
2. 选 **release** → 签名方式 **APK**（不是 Bundle，便于直接安装）→ 完成。
3. 产物在 `android/app/build/outputs/apk/release/app-release.apk`，传手机安装。
4. 以后升级：用**同一个 keystore** 重新构建 release，覆盖安装即可保留数据。

## 命令行出签名版（可选）
```bash
cd android
./gradlew assembleRelease   # 需在 android/gradle.properties 或 key.properties 配置签名
```
建议在 Android Studio 图形界面签名，更省事。

## 首次打开的权限
- 定位权限选 **“始终允许 / 允许所有时间”**。
- 允许**通知**（后台记录会有前台服务通知，防止被系统杀掉）。

## 以后如何更新功能（重要）
- 因为网页是**离线内置**的，改了网站 `greenway` 后，要让 APK 也更新，需把最新网页资源复制进 `www/` 再重新打包：
  ```bash
  # 把网站目录的 index.html、css、js、vendor、icons、manifest、sw 覆盖到 www/ 后：
  npx cap sync android
  ```
  然后重新 Build APK。
- 账号/线路数据在服务器，不受打包影响。
- 若你更希望“改网站即生效、无需重装 APK”，可改回**在线模式**：在 `capacitor.config.json` 加回 `"server": { "url": "https://blessyou.net.cn/rights/greenway/" }`，再 `npx cap sync android`。（代价：不联网时打不开。）

## 图标
- 已用你的印章 logo 生成各分辨率 `mipmap-*/ic_launcher(_round/_foreground).png`，自适应图标背景为白色。

## 说明
- 后台定位插件：`@capacitor-community/background-geolocation`（安卓前台服务）。iOS 未配置。
- 网页端 `js/app.js` 已自动判断：在原生壳里用后台定位 + 接口走绝对地址 `https://blessyou.net.cn/rights/greenway/api.php`；在浏览器里用相对路径。
