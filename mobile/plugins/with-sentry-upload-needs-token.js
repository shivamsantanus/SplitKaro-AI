// Release builds upload JS source maps to Sentry, and that upload fails the Gradle build when no
// SENTRY_AUTH_TOKEN is set. Until the Sentry account exists (and for local release builds, which never
// have the token), skip the upload instead. Decided when Gradle runs, not at prebuild, so the app config
// stays the same in every shell: the "fingerprint" runtime version hashes it, and a config that differed
// between `eas build` and `eas update` would make every OTA update miss its builds.
// Android only: iOS builds wait for the Apple account; see mobile/README.md section 15.
const { withAppBuildGradle } = require('expo/config-plugins');

const MARKER = '// with-sentry-upload-needs-token';

module.exports = function withSentryUploadNeedsToken(config) {
  return withAppBuildGradle(config, (gradleConfig) => {
    const contents = gradleConfig.modResults.contents;
    if (contents.includes(MARKER)) return gradleConfig;
    // At the end of the file, so it always follows Sentry's `apply from: ...sentry.gradle.kts`, which sets
    // the default it replaces; sentry.gradle.kts reads it only after this file has been evaluated.
    gradleConfig.modResults.contents =
      `${contents.trimEnd()}\n\n${MARKER}\n` +
      // A blank token counts as none. sentry.gradle.kts casts the result to Boolean, so both branches are booleans.
      'project.ext.shouldSentryAutoUploadGeneral = { -> System.getenv("SENTRY_AUTH_TOKEN")?.trim() ? System.getenv("SENTRY_DISABLE_AUTO_UPLOAD") != "true" : false }\n';
    return gradleConfig;
  });
};
