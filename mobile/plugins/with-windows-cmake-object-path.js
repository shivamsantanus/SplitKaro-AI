// Windows builds fail in the C++ codegen of native libraries ("Filename longer than 260
// characters"): Expo 58 raises CMAKE_OBJECT_PATH_MAX to 1024, but AGP's CMake 3.22.1 ships a
// Ninja without long-path support, and Windows long paths are off by default. 0 restores
// CMake's default, which shortens long object file names with a hash. Only applied when
// prebuild runs on Windows, so EAS (Linux) builds keep Expo's default.
const { withGradleProperties } = require('expo/config-plugins');

const KEY = 'expo.android.cmakeObjectPathMax';

module.exports = function withWindowsCmakeObjectPath(config) {
  if (process.platform !== 'win32') return config;
  return withGradleProperties(config, (gradleConfig) => {
    gradleConfig.modResults = gradleConfig.modResults.filter((item) => !(item.type === 'property' && item.key === KEY));
    gradleConfig.modResults.push({ type: 'property', key: KEY, value: '0' });
    return gradleConfig;
  });
};
