// Expo's default Metro config plus Sentry's debug IDs, which tie each bundle to its source map.
const { getSentryExpoConfig } = require('@sentry/react-native/metro');

module.exports = getSentryExpoConfig(__dirname);
