// Signs local builds (`npx expo run:android`) with a keystore private to this machine
// instead of the React Native template's android/app/debug.keystore. The template key
// is public, so a Google OAuth client registered for its SHA-1 would let any APK named
// com.splitkaro.app get ID tokens for our backend. Setup: mobile/README.md, "Google sign-in".
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withAppBuildGradle } = require('expo/config-plugins');

const DEFAULT_KEYSTORE = path.join(os.homedir(), '.android', 'splitkaro-debug.keystore');
// Any storeFile, not just the template's, so a prebuild without --clean can re-run this.
const DEBUG_STORE_FILE = /(signingConfigs\s*\{\s*debug\s*\{\s*storeFile\s+)file\('(?:[^'\\]|\\.)*'\)/;

module.exports = function withLocalDebugKeystore(config) {
  return withAppBuildGradle(config, (gradleConfig) => {
    // EAS replaces the signing configs with its own managed keystore.
    if (process.env.EAS_BUILD === 'true') return gradleConfig;

    // Absolute, so the file checked here is the one Gradle opens (it resolves from android/app).
    const keystore = path.resolve(process.env.SPLITKARO_DEBUG_KEYSTORE || DEFAULT_KEYSTORE);
    // On another drive (Windows), path.relative returns an absolute path rather than '..\…'.
    const fromProject = path.relative(gradleConfig.modRequest.projectRoot, keystore);
    if (!fromProject.startsWith('..') && !path.isAbsolute(fromProject)) {
      throw new Error(`with-local-debug-keystore: keep the keystore outside the project (${keystore}); it must never be committed.`);
    }
    // Failing beats silently signing with the public key, whose SHA-1 must never be registered.
    if (!fs.existsSync(keystore)) {
      throw new Error(
        `with-local-debug-keystore: ${keystore} not found. Create it with:\n` +
          `  keytool -genkeypair -keystore "${keystore}" -storepass android -alias androiddebugkey -keypass android ` +
          `-keyalg RSA -keysize 2048 -validity 10000 -dname "CN=SplitKaro Debug, O=SplitKaro, C=IN"\n` +
          'or point SPLITKARO_DEBUG_KEYSTORE at an existing one. See mobile/README.md, "Google sign-in".',
      );
    }

    const contents = gradleConfig.modResults.contents;
    if (!DEBUG_STORE_FILE.test(contents)) {
      throw new Error('with-local-debug-keystore: signingConfigs.debug.storeFile not found in app/build.gradle');
    }
    // The template's storePassword/keyAlias/keyPassword stay: android / androiddebugkey / android.
    const storeFile = keystore.replace(/\\/g, '/').replace(/'/g, "\\'");
    gradleConfig.modResults.contents = contents.replace(DEBUG_STORE_FILE, (_, prefix) => `${prefix}file('${storeFile}')`);
    return gradleConfig;
  });
};
