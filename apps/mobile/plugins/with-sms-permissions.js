const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Adds required Android permissions for SMS reading and receiving:
 * - READ_SMS: Read existing SMS messages
 * - RECEIVE_SMS: Receive new SMS messages in real-time
 *
 * Official refs:
 * - SMS permissions: https://developer.android.com/reference/android/Manifest.permission#READ_SMS
 * - Google Play policy: https://support.google.com/googleplay/android-developer/answer/9047303
 */
const withSmsPermissions = (config) => {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults;

    const ensureUsesPermission = (name) => {
      const uses = manifest.manifest['uses-permission'] ?? [];
      const already = uses.some((p) => p?.$?.['android:name'] === name);
      if (already) return;
      uses.push({ $: { 'android:name': name } });
      manifest.manifest['uses-permission'] = uses;
    };

    // SMS permissions for text message tracking
    ensureUsesPermission('android.permission.READ_SMS');
    ensureUsesPermission('android.permission.RECEIVE_SMS');

    return config;
  });
};

module.exports = withSmsPermissions;
