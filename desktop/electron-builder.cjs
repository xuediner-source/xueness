// Marketplace plugins are not in the installer: core keeps their descriptors, and each package is downloaded
// from the xueness-marketplace repository on GitHub when the user installs it.
const backendNodeModules = (extraExcludes) => ({
  // electron-builder excludes a source root's node_modules during extraResources copying.
  from: '../ts/dist/node_modules',
  to: 'backend-ts/node_modules',
  filter: ['**/*', '!**/*.map', '!**/*.pdb', ...extraExcludes],
});

const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const signed = process.env.XUENESS_SIGN_DESKTOP === '1';
if (!signed && (process.env.CSC_LINK || process.env.WIN_CSC_LINK)) {
  throw new Error('Set XUENESS_SIGN_DESKTOP=1 when providing a desktop signing certificate.');
}
if (signed && process.platform === 'darwin' && !(
  process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER ||
  process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID ||
  process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE
)) throw new Error('A signed Mac release requires notarization credentials.');

/**
 * Without a certificate Electron's own signature stayed in the package, naming "Electron" and sealing files that are no longer
 * there: macOS called the application damaged and mixed up its permissions. An ad-hoc signature says nothing about who made
 * it (Gatekeeper still asks), but it covers what is really in the package. The build stops when it does not hold.
 */
async function sealUnsignedMac({ electronPlatformName, appOutDir, packager }) {
  if (signed || electronPlatformName !== 'darwin' || process.platform !== 'darwin') return;
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`), run = (...args) => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' });
  run('--force', '--deep', '--sign', '-', app);
  run('--verify', '--deep', '--strict', '--verbose=2', app);
}

module.exports = {
  afterPack: sealUnsignedMac,
  forceCodeSigning: signed,
  extraMetadata: { signedMac: signed && process.platform === 'darwin' },
  appId: 'app.xueness.desktop', productName: 'Xueness', asar: true,
  electronLanguages: ['en-US', 'zh-CN', 'zh_CN'],
  directories: { output: 'release', buildResources: 'build' },
  publish: [{ provider: 'github', owner: 'xuediner-source', repo: 'xueness', releaseType: 'release' }],
  files: ['src/**/*', 'package.json'],
  extraResources: [
    // Runtime resolves @xueness/* inside backend-ts/node_modules; keep only plugin manifests outside node_modules for optional descriptors.
    { from: '../ts/dist', to: 'backend-ts', filter: ['**/*', '!**/*.map', '!**/*.pdb', '!packages/**', '!plugins/**', 'plugins/*/manifest.json'] },
    { from: '../webapp/dist', to: 'webapp' },
    { from: '../webapp/node_modules/playwright', to: 'browser-runtime/node_modules/playwright' },
    { from: '../webapp/node_modules/playwright-core', to: 'browser-runtime/node_modules/playwright-core' },
    { from: '../LICENSE', to: 'LICENSE' },
    { from: '../NOTICE.md', to: 'NOTICE.md' },
  ],
  mac: { target: ['dmg', 'zip'], category: 'public.app-category.developer-tools',
    icon: '../webapp/public/icon_512@2x.png', ...(signed ? { notarize: true, hardenedRuntime: true } : { identity: null, notarize: false }),
    extendInfo: { NSMicrophoneUsageDescription: 'Xueness listens only while you keep live voice switched on. What you say is written down on this Mac, or by the transcription service you entered.',
      NSSpeechRecognitionUsageDescription: 'Xueness writes down what you say on this Mac itself, so that you can tell it what to do. Nothing of it leaves the Mac.' },
    extraResources: [backendNodeModules([
      '!@xueness/plugin-native_ops/assets/runtime/win32-*{,/**}',
      '!@xueness/plugin-native_ops/assets/runtime/linux-*{,/**}',
      '!@xueness/plugin-os_cua/native/*.cs',
      '!@xueness/plugin-os_cua/native/*.ps1',
      '!@xueness/plugin-os_cua/native/ax_native.node',
      '!@xueness/plugin-os_cua/native/windows-ax-*.mjs',
    ])],
    artifactName: 'Xueness-${version}-macos-${arch}.${ext}' },
  win: { target: ['nsis', 'zip'], icon: '../webapp/public/favicon.ico',
    extraResources: [backendNodeModules([
      '!@xueness/plugin-native_ops/assets/runtime/darwin-*{,/**}',
      '!@xueness/plugin-native_ops/assets/runtime/linux-*{,/**}',
      '!@xueness/plugin-os_cua/native/*.swift',
      '!@xueness/plugin-voice/native{,/**}',
      '!@xueness/plugin-os_cua/native/xueness-os-cua',
    ])],
    artifactName: 'Xueness-${version}-windows-${arch}-portable.${ext}' },
  linux: {
    extraResources: [backendNodeModules([
      '!@xueness/plugin-native_ops/assets/runtime/darwin-*{,/**}',
      '!@xueness/plugin-native_ops/assets/runtime/win32-*{,/**}',
      '!@xueness/plugin-os_cua/native/*.swift',
      '!@xueness/plugin-voice/native{,/**}',
      '!@xueness/plugin-os_cua/native/*.cs',
      '!@xueness/plugin-os_cua/native/*.ps1',
      '!@xueness/plugin-os_cua/native/ax_native.node',
      '!@xueness/plugin-os_cua/native/windows-ax-*.mjs',
      '!@xueness/plugin-os_cua/native/xueness-os-cua',
    ])],
  },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true,
    perMachine: false, createDesktopShortcut: true, createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false, artifactName: 'Xueness-${version}-windows-${arch}-setup.${ext}' },
};
