/**
 * The only thing the desktop window gets beyond the web page (ADR-0018, amends ADR-0009): the
 * update's state and its buttons. Sandboxed preload: only `electron`'s renderer modules, no
 * Node. A browser tab on the same address has none of this: it goes through the Daemon (ADR-0024).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const call = (name: string) => () => ipcRenderer.invoke(`updates:${name}`) as Promise<unknown>;

contextBridge.exposeInMainWorld("reatorUpdates", {
  status: call("status"),
  check: call("check"),
  download: call("download"),
  updateNow: call("updateNow"),
  cancel: call("cancel"),
  skip: call("skip"),
  later: call("later"),
  install: call("install"),
  openFolder: call("openFolder"),
  /** The user answered or changed "Verificar automaticamente": read the settings again. */
  policyChanged: call("policyChanged"),
  /** Another language is in use: the menus read it from the Daemon (ADR-0023). */
  languageChanged: call("languageChanged"),
  subscribe(listener: (status: unknown) => void): () => void {
    const handler = (_e: IpcRendererEvent, status: unknown) => listener(status);
    ipcRenderer.on("updates:status", handler);
    return () => ipcRenderer.removeListener("updates:status", handler);
  },
});
