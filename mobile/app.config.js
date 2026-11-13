// app.json holds the whole config. This file only adds what a local test build asks for in its shell,
// so it must return app.json unchanged otherwise: the "fingerprint" runtime version hashes the config,
// and anything read from the environment here would split builds from their OTA updates.
//
// ALLOW_CLEARTEXT_HTTP=1: a local release build that talks to the local test server over plain HTTP
// (README section 15). Never set it in eas.json: store builds must refuse cleartext traffic.
module.exports = ({ config }) => {
  if (process.env.ALLOW_CLEARTEXT_HTTP !== '1') return config;
  if (process.env.EAS_BUILD === 'true') {
    throw new Error('ALLOW_CLEARTEXT_HTTP is for local test builds only; remove it from the EAS build environment.');
  }

  let found = false;
  const plugins = (config.plugins ?? []).map((plugin) => {
    const [name, props = {}] = Array.isArray(plugin) ? plugin : [plugin];
    if (name !== 'expo-build-properties') return plugin;
    found = true;
    return [name, { ...props, android: { ...props.android, usesCleartextTraffic: true } }];
  });
  if (!found) plugins.push(['expo-build-properties', { android: { usesCleartextTraffic: true } }]);

  return {
    ...config,
    plugins,
    // A test build must never pull an OTA update: those are bundled for the live server.
    updates: { ...config.updates, enabled: false },
  };
};
