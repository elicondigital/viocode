import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("viocodeDesktop", {
  pickDirectory: () => ipcRenderer.invoke("viocode:pick-directory") as Promise<string | null>,
  detectClis: () => ipcRenderer.invoke("viocode:detect-clis") as Promise<Array<{ id: string; command: string; available: boolean }>>,
  getControlPlaneUrl: () => ipcRenderer.invoke("viocode:get-control-plane") as Promise<string>,
  setControlPlaneUrl: (url: string) => ipcRenderer.invoke("viocode:set-control-plane", url) as Promise<void>,
});
