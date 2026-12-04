// Marketplace plugins are not in the installer: core keeps their descriptors, and each package is downloaded
// from the xueness-marketplace repository on GitHub when the user installs it.
const backendNodeModules = (extraExcludes) => ({
  // electron-builder excludes a source root's node_modules during extraResources copying.
  from: '../ts/dist/node_modules',
  to: 'backend-ts/node_modules',
  filter: ['**/*', '!**/*.map', '!**/*.pdb', ...extraExcludes],
});

module.exports = {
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
    icon: '../webapp/public/icon_512@2x.png', identity: null,
    extendInfo: { NSMicrophoneUsageDescription: 'Xueness requests microphone access only when you choose Allow in its permission guide. No recording starts during setup.' },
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
      '!@xueness/plugin-os_cua/native/xueness-os-cua',
    ])],
    artifactName: 'Xueness-${version}-windows-${arch}-portable.${ext}' },
  linux: {
    extraResources: [backendNodeModules([
      '!@xueness/plugin-native_ops/assets/runtime/darwin-*{,/**}',
      '!@xueness/plugin-native_ops/assets/runtime/win32-*{,/**}',
      '!@xueness/plugin-os_cua/native/*.swift',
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
