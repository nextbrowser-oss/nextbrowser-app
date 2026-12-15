const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("macSetup", (action, value) => ipcRenderer.invoke("mac-setup", action, value));
