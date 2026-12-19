/* ============================================================
   棍涛舞团 · Windows 桌面客户端主进程（Electron + NSIS）
   ------------------------------------------------------------
   界面：index.html（主站，随站点资源打包到 site/）
   系统级能力：
     1) 应用内托盘图标，关闭时可选「最小化到托盘 / 直接关闭」
        —— 仅当渲染进程报告「调试模式 + 允许时段/超管」时提示，
           其余情况直接关闭，保持普通体验不变。
     2) 移除 B站 iframe 的 X-Frame-Options / CSP frame-ancestors，
        让页面里的 B站小窗口能真正内嵌显示。
     3) 渲染进程状态通过 preload 桥的 desktop-state 事件上报。
   ============================================================ */
const { app, BrowserWindow, Tray, Menu, dialog, session, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
let tray = null;
let isQuitting = false;

// 渲染进程上报的最新状态：{ devMode, bypass, superAdmin, inWindow, at }
let pageState = { devMode: false, bypass: false, superAdmin: false, inWindow: false };

function siteFile(name) {
    // 打包后资源在 process.resourcesPath/site/；开发时在 ../ 下
    const packed = path.join(process.resourcesPath || '', 'site', name);
    if (process.resourcesPath && fs.existsSync(packed)) return packed;
    return path.join(__dirname, '..', name);
}

function iconPath() {
    // 托盘图标：优先 build/icon.ico，其次站点 start.jpg
    const ico = path.join(__dirname, 'build', 'icon.ico');
    if (fs.existsSync(ico)) return ico;
    return siteFile('start.jpg');
}

function shouldConfirmClose() {
    // 需求：进入调试模式后，处于允许时段（或超管）时，关闭程序给出二选一提示
    return !!(pageState && pageState.devMode && pageState.bypass);
}

function createWindow() {
    win = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 960,
        minHeight: 640,
        title: '棍涛舞团',
        icon: iconPath(),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            webSecurity: true,
            allowRunningInsecureContent: false
        }
    });

    win.loadFile(siteFile('index.html'));

    // 拦截关闭：满足条件时弹「最小化到托盘 / 直接关闭」
    win.on('close', (e) => {
        if (isQuitting) return; // 退出流程中，放行
        if (!shouldConfirmClose()) return; // 普通模式：默认直接关闭
        e.preventDefault();
        dialog.showMessageBox(win, {
            type: 'question',
            buttons: ['最小化到托盘', '直接关闭程序'],
            defaultId: 0,
            cancelId: 0,
            title: '关闭程序',
            message: '要如何关闭棍涛舞团？',
            detail: '最小化到托盘：程序继续在后台运行，可从托盘图标恢复。'
        }).then((r) => {
            if (r.response === 0) {
                win.hide(); // 最小化到托盘
            } else {
                isQuitting = true;
                app.quit();
            }
        }).catch(() => {});
    });

    // 外部链接一律用系统浏览器打开，避免劫持
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) require('electron').shell.openExternal(url);
        return { action: 'deny' };
    });
}

function createTray() {
    try {
        let img = nativeImage.createFromPath(iconPath());
        if (img.isEmpty()) img = nativeImage.createEmpty();
        tray = new Tray(img);
        tray.setToolTip('棍涛舞团');
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: '显示主窗口', click: () => { if (win) { win.show(); win.focus(); } } },
            { label: '最小化到托盘', click: () => { if (win) win.hide(); } },
            { type: 'separator' },
            { label: '退出程序', click: () => { isQuitting = true; app.quit(); } }
        ]));
        tray.on('click', () => {
            if (!win) return;
            if (win.isVisible()) { win.hide(); } else { win.show(); win.focus(); }
        });
    } catch (e) {
        // 托盘创建失败不影响主程序运行
    }
}

function stripFramingHeaders() {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        const headers = Object.assign({}, details.responseHeaders || {});
        // B站页面带 X-Frame-Options / CSP frame-ancestors，移除后才能被 iframe 内嵌
        for (const k of Object.keys(headers)) {
            const lower = k.toLowerCase();
            if (lower === 'x-frame-options' ||
                lower === 'content-security-policy' ||
                lower === 'content-security-policy-report-only') {
                delete headers[k];
            }
        }
        callback({ responseHeaders: headers });
    });
}

ipcMain.on('desktop-state', (event, state) => {
    if (state && typeof state === 'object') pageState = state;
});

app.whenReady().then(() => {
    stripFramingHeaders();
    createWindow();
    createTray();
});

app.on('window-all-closed', () => {
    // 桌面客户端：关闭窗口通常指退出；最小化到托盘时窗口只是隐藏，不会触发这里
    if (isQuitting || process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else if (win) { win.show(); win.focus(); }
});

app.on('before-quit', () => { isQuitting = true; });
