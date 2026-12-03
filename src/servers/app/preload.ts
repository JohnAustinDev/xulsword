import { contextBridge, crashReporter, ipcRenderer, webUtils } from 'electron';
import getIPC, { getProcessInfo } from '../../preload.ts';

// The main process sends crash reports for renderer processes too, but extra
// parameters only apply to the process that adds them. So each window adds
// its window type (the name of its html file, ie. xulswordWin) to its own
// crash reports.
crashReporter.addExtraParameter(
  'windowType',
  window.location.pathname.replace(/^.*\//, '').replace(/\.html$/, ''),
);

contextBridge.exposeInMainWorld('IPC', getIPC(ipcRenderer));

contextBridge.exposeInMainWorld('ProcessInfo', getProcessInfo(process));

// Since Electron 32, File objects no longer have a 'path' property, and the
// path of a file dropped on a window is only available from webUtils in the
// preload script. Expose a function that returns it ('' if the File is not
// from the local file system).
contextBridge.exposeInMainWorld('getPathForFile', (file: File) =>
  webUtils.getPathForFile(file),
);
