// expo-updates holds back loading the app in release builds until it has picked the bundle to run, and while it
// waits, expo's ReactActivityDelegateWrapper drops every onNewIntent (`if (!loadAppReady.isCompleted) return false`,
// still so in expo 58.0.25). A notification tap on a killed app arrives exactly then: the task is still in Recents,
// so Android recreates MainActivity with the task's old launcher intent and hands the tap over as a new intent,
// which is lost, and the app opens on Home. Shares and deep links that cold-start the app take the same path.
// Without the delay, expo-updates picks the bundle on the main thread at start-up instead (a local read here, since
// fallbackToCacheTimeout is 0). Found on the Redmi in Phase 11; see mobile/README.md section 13.
const { withGradleProperties } = require('expo/config-plugins');

const KEY = 'EX_UPDATES_ANDROID_DELAY_LOAD_APP';

module.exports = function withUpdatesNoDelayLoad(config) {
  return withGradleProperties(config, (gradleConfig) => {
    gradleConfig.modResults = gradleConfig.modResults.filter((item) => !(item.type === 'property' && item.key === KEY));
    gradleConfig.modResults.push({ type: 'property', key: KEY, value: 'false' });
    return gradleConfig;
  });
};
