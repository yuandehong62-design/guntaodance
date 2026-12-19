/* 棍涛舞团桌面客户端 · 预加载桥
   仅向网页暴露最小、只读的桌面能力；网页形式（浏览器打开 HTML）不会加载本文件。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('guntaoDesktop', {
    isDesktop: true,
    // 网页把调试/时段/超管状态同步给主进程，用于关闭程序时的二选一提示
    setState: (state) => ipcRenderer.send('desktop-state', state || {})
});
