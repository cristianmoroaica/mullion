const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("api", {
  load: () => ipcRenderer.invoke("load"),
  save: (tasks) => ipcRenderer.invoke("save", tasks)
});
