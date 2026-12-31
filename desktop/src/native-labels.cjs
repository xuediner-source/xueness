const LABELS = Object.freeze({
  zh: Object.freeze({
    about: '关于 Xueness', services: '服务', hideApp: '隐藏 Xueness', hideOthers: '隐藏其他', showAll: '显示全部',
    quit: '退出 Xueness', edit: '编辑', undo: '撤销', redo: '重做', cut: '剪切', copy: '复制', paste: '粘贴',
    selectAll: '全选', view: '视图', reload: '重新载入', resetZoom: '恢复默认缩放', zoomIn: '放大', zoomOut: '缩小',
    fullscreen: '切换全屏', window: '窗口', minimize: '最小化', zoom: '缩放', bringToFront: '全部置于最前面',
    closeWindow: '关闭窗口', file: '文件', startupErrorTitle: 'Xueness 启动失败',
    startupErrorMessage: '无法启动内置后端。请确认应用文件完整，并重新打开 Xueness。你的会话与模型配置保留在应用数据目录中。',
    reopenErrorMessage: '无法重新打开工作台。请重新启动 Xueness。你的会话与模型配置保留在应用数据目录中。',
    projectFolderTitle: '选择项目文件夹', backendStoppedTitle: 'Xueness 后端已停止',
    backendStoppedMessage: '重新启动后可以接着用。已保存的会话不会丢，正在运行的任务停在最后保存的一步。',
    pageCrashedTitle: '界面又停止了', pageCrashedMessage: '刚刚已经自动恢复过一次。后台任务不受影响，可以再载入一次。',
    pageStuckTitle: '界面没有响应', pageStuckMessage: '可以再等一会儿，或重新载入界面。后台任务不受影响，没发送的内容会保留。', keepWaiting: '继续等待',
    quitRunningTitle: '还有任务或终端在运行', quitRunningMessage: '现在退出会停下它们。任务已完成的步骤会保留，下次打开可以继续。\n只是关闭窗口的话，任务会在后台继续。', stayOpen: '不退出', quitAnyway: '仍要退出',
    updateNotReady: '更新服务尚未准备完成。', updatePermission: '无法确认桌面更新权限。',
    updateBusy: '请先结束当前任务，再重启更新。',
    nodeExplicitUnusable: 'XUENESS_FRONT_DOOR_NODE 指向的程序无法运行：{0}\n请把它改成 Node.js {1} 或更新版本的 node 可执行文件，或删除这个环境变量以使用内置运行时。',
    nodeExplicitTooOld: 'XUENESS_FRONT_DOOR_NODE 指向的 Node 版本是 {0}，从源码运行需要 {1} 或更新版本。请更换路径，或删除这个环境变量以使用内置运行时。',
    nodeMissing: '从源码运行需要 Node.js {1} 或更新版本，但没有找到可用的 Node{0}。请安装 Node.js 24 LTS，或把 XUENESS_FRONT_DOOR_NODE 设为 node 可执行文件的路径。',
    backendLaunchFailed: '无法运行后端程序（{0}）。',
    backendStartupLog: '后端输出：',
    backendTimedOut: '内置后端在 {0} 秒内没有就绪。电脑繁忙时可能出现这种情况，通常重新启动即可。你的会话与模型配置保留在应用数据目录中。',
    retryStart: '重新启动', quitStart: '退出',
    computerControl: Object.freeze({ acting: 'Xueness 正在控制电脑', looking: 'Xueness 正在查看屏幕', waiting: 'Xueness 在等你批准', stopping: '正在停止…', stop: '停止',
      open: '打开 Xueness', shortcut: '也可以按 {0}', seconds: '{0} 秒', minutes: '{0} 分 {1} 秒',
      // With the name of what it is done to, and without one.
      steps: Object.freeze({ think: ['', '在想下一步'], look: ['', '在看屏幕'], press: ['按「{0}」', '点一下'], type: ['在「{0}」里输入', '在输入'], key: ['按 {0}', '在按键'], open: ['打开「{0}」', '在打开程序'], scroll: ['在滚动', '在滚动'], drag: ['在拖动', '在拖动'] }),
      allow: '允许', refuse: '不要', named: '「{0}」', asks: Object.freeze({ payment: '要付款吗？', credentials: '要登录或填账号吗？', signature: '要替你签名吗？', sends: '要发送吗？', deletes: '要删除吗？', risky: '这一步可能收不回来，要做吗？',
        closes: '要关掉吗？', power: '要锁屏、关机或强制退出吗？', 'return-sends': '按回车可能会发出去，要按吗？', 'run-box': '要打开「运行」吗？', other: '拿不准这一步，要做吗？' }) }),
  }),
  en: Object.freeze({
    about: 'About Xueness', services: 'Services', hideApp: 'Hide Xueness', hideOthers: 'Hide Others', showAll: 'Show All',
    quit: 'Quit Xueness', edit: 'Edit', undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste',
    selectAll: 'Select All', view: 'View', reload: 'Reload', resetZoom: 'Reset Zoom', zoomIn: 'Zoom In', zoomOut: 'Zoom Out',
    fullscreen: 'Toggle Full Screen', window: 'Window', minimize: 'Minimize', zoom: 'Zoom', bringToFront: 'Bring All to Front',
    closeWindow: 'Close Window', file: 'File', startupErrorTitle: 'Xueness failed to start',
    startupErrorMessage: 'The built-in backend could not start. Check that the application is complete, then reopen Xueness. Your sessions and model settings remain in the application data folder.',
    reopenErrorMessage: 'The workbench could not be reopened. Restart Xueness. Your sessions and model settings remain in the application data folder.',
    projectFolderTitle: 'Choose project folder', backendStoppedTitle: 'Xueness backend stopped',
    backendStoppedMessage: 'Restart to carry on. Saved sessions are kept, and running tasks stopped at the last saved step.',
    pageCrashedTitle: 'The window stopped again', pageCrashedMessage: 'It was restored once just now. Background tasks are not affected; you can load it again.',
    pageStuckTitle: 'The window is not responding', pageStuckMessage: 'Wait a little longer, or reload the window. Background tasks are not affected and unsent text is kept.', keepWaiting: 'Keep Waiting',
    quitRunningTitle: 'Tasks or terminals are still running', quitRunningMessage: 'Quitting now stops them. Finished steps of a task are kept and you can continue next time.\nIf you only close the window, tasks go on in the background.', stayOpen: 'Stay Open', quitAnyway: 'Quit Anyway',
    updateNotReady: 'The update service is not ready yet.', updatePermission: 'Could not verify desktop update permission.',
    updateBusy: 'Finish the current task before restarting to install the update.',
    nodeExplicitUnusable: 'XUENESS_FRONT_DOOR_NODE points to a program that cannot run: {0}\nSet it to a Node.js {1}+ executable, or remove the variable to use the built-in runtime.',
    nodeExplicitTooOld: 'XUENESS_FRONT_DOOR_NODE points to Node {0}; running from source needs {1} or newer. Change the path, or remove the variable to use the built-in runtime.',
    nodeMissing: 'Running from source needs Node.js {1} or newer, but no usable Node was found{0}. Install Node.js 24 LTS, or set XUENESS_FRONT_DOOR_NODE to a node executable.',
    backendLaunchFailed: 'The backend program could not be run ({0}).',
    backendStartupLog: 'Backend output:',
    backendTimedOut: 'The built-in backend was not ready within {0} seconds. This can happen while the computer is busy; restarting usually helps. Your sessions and model settings remain in the application data folder.',
    retryStart: 'Restart', quitStart: 'Quit',
    computerControl: Object.freeze({ acting: 'Xueness is controlling this computer', looking: 'Xueness is looking at the screen', waiting: 'Xueness is waiting for your approval', stopping: 'Stopping…', stop: 'Stop',
      open: 'Open Xueness', shortcut: '{0} stops it as well', seconds: '{0}s', minutes: '{0}m {1}s',
      steps: Object.freeze({ think: ['', 'Thinking about the next step'], look: ['', 'Looking at the screen'], press: ['Pressing “{0}”', 'Clicking'], type: ['Typing into “{0}”', 'Typing'], key: ['Pressing {0}', 'Pressing a key'], open: ['Opening “{0}”', 'Opening a program'], scroll: ['Scrolling', 'Scrolling'], drag: ['Dragging', 'Dragging'] }),
      allow: 'Allow', refuse: 'No', named: '“{0}”', asks: Object.freeze({ payment: 'Pay?', credentials: 'Sign in or enter an account?', signature: 'Sign for you?', sends: 'Send?', deletes: 'Delete?', risky: 'This may not be undoable. Go on?',
        closes: 'Close it?', power: 'Lock, shut down or force quit?', 'return-sends': 'Return may send it. Press it?', 'run-box': 'Open Run?', other: 'Not sure about this step. Go on?' }) }),
  }),
});

function getNativeLabels(locale = 'zh') {
  return LABELS[locale] || LABELS.zh;
}

const fill = (template, ...values) => values.reduce((text, value, index) => text.replaceAll(`{${index}}`, String(value ?? '')), template);

/** The startup error dialog body: the general message plus what actually failed. */
function describeStartupFailure(error, labels) {
  if (error?.code === 'XUENESS_NODE_RUNTIME') {
    const { executable, version, minimum } = error.detail ?? {};
    if (error.reason === 'explicit-unusable') return fill(labels.nodeExplicitUnusable, executable, minimum);
    if (error.reason === 'explicit-too-old') return fill(labels.nodeExplicitTooOld, version, minimum);
    return fill(labels.nodeMissing, version ? ` (PATH: ${version})` : '', minimum);
  }
  const parts = [error?.timedOut && error.timeoutMs ? fill(labels.backendTimedOut, Math.round(error.timeoutMs / 1000)) : labels.startupErrorMessage];
  if (error?.spawnError) parts.push(fill(labels.backendLaunchFailed, error.spawnError));
  if (error?.startupLog) parts.push(`${labels.backendStartupLog}\n${error.startupLog.split(/\r?\n/).slice(-12).join('\n')}`);
  return parts.join('\n\n');
}

function buildApplicationMenu(locale, platform) {
  const labels = getNativeLabels(locale);
  const mac = platform === 'darwin';
  return [
    ...(mac ? [{ label: 'Xueness', submenu: [
      { label: labels.about, role: 'about' },
      { type: 'separator' },
      { label: labels.services, role: 'services' },
      { type: 'separator' },
      { label: labels.hideApp, role: 'hide' },
      { label: labels.hideOthers, role: 'hideOthers' },
      { label: labels.showAll, role: 'unhide' },
      { type: 'separator' },
      { label: labels.quit, role: 'quit' },
    ] }] : []),
    // macOS keeps Close Window in File (Cmd+W); Quit remains in the app menu.
    // Windows keeps Quit in File (Alt+F), where its role also supplies the native shortcut.
    ...(mac ? [{ label: labels.file, submenu: [{ label: labels.closeWindow, role: 'close' }] }]
      : [{ label: labels.file, submenu: [{ label: labels.quit, role: 'quit' }] }]),
    { label: labels.edit, submenu: [
      { label: labels.undo, role: 'undo' }, { label: labels.redo, role: 'redo' }, { type: 'separator' },
      { label: labels.cut, role: 'cut' }, { label: labels.copy, role: 'copy' },
      { label: labels.paste, role: 'paste' }, { label: labels.selectAll, role: 'selectAll' },
    ] },
    { label: labels.view, submenu: [
      { label: labels.reload, role: 'reload' }, { label: labels.resetZoom, role: 'resetZoom' },
      { label: labels.zoomIn, role: 'zoomIn' }, { label: labels.zoomOut, role: 'zoomOut' },
      { label: labels.fullscreen, role: 'togglefullscreen' },
    ] },
    { label: labels.window, submenu: [
      { label: labels.minimize, role: 'minimize' },
      // role 'zoom' / 'front' 只在 macOS 生效；Windows 上是空操作，不展示。
      ...(mac ? [{ label: labels.zoom, role: 'zoom' }, { type: 'separator' }, { label: labels.bringToFront, role: 'front' }]
        : [{ type: 'separator' }, { label: labels.closeWindow, role: 'close' }]),
    ] },
  ];
}

module.exports = { getNativeLabels, buildApplicationMenu, describeStartupFailure };
