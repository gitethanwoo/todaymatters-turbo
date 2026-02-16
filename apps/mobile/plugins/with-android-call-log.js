const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Adds required Android permissions for call log access:
 * - READ_CALL_LOG: Read call history (incoming, outgoing, missed calls)
 * - READ_PHONE_STATE: Read phone state (required for some call log operations)
 *
 * Official refs:
 * - Call log permissions: https://developer.android.com/reference/android/Manifest.permission#READ_CALL_LOG
 * - Phone state: https://developer.android.com/reference/android/Manifest.permission#READ_PHONE_STATE
 * - Google Play policy: https://support.google.com/googleplay/android-developer/answer/9047303
 */
const withAndroidCallLog = (config) => {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults;

    const ensureUsesPermission = (name) => {
      const uses = manifest.manifest['uses-permission'] ?? [];
      const already = uses.some((p) => p?.$?.['android:name'] === name);
      if (already) return;
      uses.push({ $: { 'android:name': name } });
      manifest.manifest['uses-permission'] = uses;
    };

    // Call log permissions for phone call tracking
    ensureUsesPermission('android.permission.READ_CALL_LOG');
    ensureUsesPermission('android.permission.READ_PHONE_STATE');

    return config;
  });
};

module.exports = withAndroidCallLog;
