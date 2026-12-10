import 'core-js/stable';
import 'regenerator-runtime/runtime';
import path from 'path';
import {
  app,
  crashReporter,
  dialog,
  BrowserWindow,
  ipcMain,
  nativeTheme,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import log from 'electron-log';
import i18n from 'i18next';
import i18nBackendMain from 'i18next-fs-backend';
import devToolsInstaller, {
  REACT_DEVELOPER_TOOLS,
} from 'electron-devtools-installer';
import { install as SourceMapInstall } from 'source-map-support';
import { G } from './G.ts';
import forceX11 from './forceX11.ts';
import { releaseGtkTheme, setNativeChrome } from './nativeChrome.ts';
import Subscription from '../../subscription.ts';
import Cache from '../../cache.ts';
import {
  clone,
  isAudioVerseKey,
  JSON_parse,
  JSON_stringify,
  keep,
  localizeString,
  pad,
  preferNewLocaleFeatureModules,
  validateModulePrefs,
} from '../../common.ts';
import C from '../../constant.ts';
import S, { completePanelPrefDefaultArrays } from '../../defaultPrefs.ts';
import {
  getModuleChange,
  getPanelChange,
  sortTabsByLocale,
} from '../../viewport.ts';
import parseSwordConf from '../parseSwordConf.ts';
import handleGlobal from '../handleG.ts';
import Dirs from '../components/dirs.ts';
import Data from '../components/data.ts';
import LibSword from '../components/libsword.ts';
import DiskCache from '../components/diskcache.ts';
import LocalFile from '../components/localFile.ts';
import Prefs from './prefs.ts';
import Window from './components/window.ts';
import {
  getCipherFailConfs,
  CipherKeyModules,
  getTabs,
  getSystemFonts,
  getAudioConfs,
  scanAudio,
} from '../common.ts';
import MainMenuBuilder, { pushPrefsToMenu } from './mainMenu.ts';
import contextMenu from './contextMenu.ts';
import {
  WindowRegistry,
  pushPrefsToWindows,
  publishSubscription,
} from './components/window.ts';
import { addBookmarkTransaction } from '../components/bookmarks.ts';

import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { LogLevel } from 'electron-log';
import type {
  GCallType,
  NewModulesType,
  RowSelection,
  SwordConfType,
  WindowDescriptorPrefType,
  WindowDescriptorType,
} from '../../type.ts';
import type { ManagerStatePref } from '../../clients/app/components/moduleManager/moduleManager.tsx';

// xulsword's window placement system requires older X11, however newer Wayland
// (the default) is more readable on large screens and zoomed-in views. New
// linux op-sys window management features are currently (2026) being developed
// to replace the X11 window placement system and then Wayland can be used.
if (process.platform === 'linux') forceX11();

app.userAgentFallback = C.HTTPUserAgent;

Dirs.init();

completePanelPrefDefaultArrays(3);

const logfile = new LocalFile(
  path.join(Dirs.path.LogDir, `xulsword.${Date.now()}.log`),
);
if (logfile.exists()) logfile.remove();
Data.write(logfile.path, 'logfile');
log.transports.console.level = C.LogLevel;
log.transports.file.level = C.LogLevel;
log.transports.file.resolvePathFn = () => logfile.path;
log.info(
  `Starting ${app.getName()} isDevelopment='${Build.isDevelopment}' LogLevel='${C.LogLevel}' logfile='${logfile.leafName}' Port='${process.env.WEBAPP_PORT}'`,
);
addBookmarkTransaction(
  -1,
  'bookmarks',
  'rootfolder',
  Prefs.getComplexValue(
    'rootfolder',
    'bookmarks',
  ) as typeof S.bookmarks.rootfolder,
);

// Crash reports of the main and renderer processes are sent to the
// CrashReporterURL build environment variable, but only when the user has
// given permission to use the Internet. Crash reports are always saved
// locally, in app.getPath('crashDumps').
if (process.env.CrashReporterURL) {
  const permission = () => Prefs.getBoolPref('global.InternetPermission');
  crashReporter.start({
    submitURL: process.env.CrashReporterURL,
    uploadToServer: permission(),
    // Upload at most one report per hour (so a crash loop can't flood the
    // server).
    rateLimit: !Build.isDevelopment,
    globalExtra: {
      xulswordVersion: Build.xulswordVersion,
      isPackaged: String(Build.isPackaged),
      isDevelopment: String(Build.isDevelopment),
      locale: Prefs.getCharPref('global.locale'),
    },
  });
  // On Linux, setUploadToServer() has no effect until the app restarts. So
  // main process reports are also marked with the current permission, which
  // is read when the crash happens, and the server discards any marked false.
  // This must not be a globalExtra key, which can't be changed.
  crashReporter.addExtraParameter('InternetPermission', String(permission()));
  Subscription.subscribe.prefsChanged(() => {
    const p = permission();
    if (p !== crashReporter.getUploadToServer()) {
      crashReporter.setUploadToServer(p);
      crashReporter.addExtraParameter('InternetPermission', String(p));
    }
  });
}

LibSword.init(
  Prefs.getComplexValue(
    'moduleManager.repositories',
  ) as ManagerStatePref['repositories'],
);

const modlist = LibSword.getModuleList();
const mods = modlist === C.NOMODULES ? [] : modlist.split('<nx>');
log.info(`Loaded ${mods.length} SWORD modules.`);

let ProgramTitle = '';

const AvailableLanguages = [
  ...new Set(
    C.Locales.map((l) => {
      return l[0];
    })
      .map((l) => {
        return [l, l.replace(/-.*$/, '')];
      })
      .flat(),
  ),
];

// Program menu direction and Chromium locale must be set now,
// before the app 'ready' event is fired, which happens even before
// i18next or configs are initialized. Direction need not be forced
// for locales in Chromium's list, like fa, but must be for ky-Arab.
{
  const lang = Prefs.getCharPref('global.locale');
  if (lang) {
    if ((C.Locales.find((l) => l[0] === lang) || [])[2] === 'rtl') {
      app.commandLine.appendSwitch('force-ui-direction', 'rtl');
    }
    app.commandLine.appendSwitch('lang', lang.replace(/-.*$/, ''));
  }
}

const appSubscriptions: Array<() => void> = [];
appSubscriptions.push(Subscription.subscribe.windowCreated(contextMenu));

if (Build.isDevelopment) SourceMapInstall();

// Make all windows appear at the same time, rather than each flashing
// up separately and reordering themselves visibly.
let SyncShow: Array<{ id: number; readyToShow: boolean }> = [];
function showApp() {
  SyncShow.forEach((x, i) => {
    const w = BrowserWindow.fromId(x.id);
    w?.show();
    if (i === SyncShow.length - 1) w?.focus();
  });
  SyncShow = [];
  if (!(Build.isDevelopment && C.DevSplash === 2)) {
    setTimeout(() => {
      Window.close({ type: 'splashWin' });
    }, 1000);
  }
}

setNativeChrome(
  G.Prefs.getCharPref('global.skin') as typeof S.prefs.global.skin,
  true,
);

ipcMain.on('global', (event: IpcMainEvent, acall: GCallType) => {
  const win = BrowserWindow.fromWebContents(event.sender)?.id ?? -1;
  event.returnValue = handleGlobal(G, win, acall, true);
});

ipcMain.handle('global', (event: IpcMainInvokeEvent, acall: GCallType) => {
  const win = BrowserWindow.fromWebContents(event.sender)?.id ?? -1;
  return handleGlobal(G, win, acall, true);
});

ipcMain.on('did-finish-render', (event: IpcMainEvent) => {
  let callingWin = BrowserWindow.fromWebContents(event.sender);
  if (!callingWin) return;
  const windowRegistry = WindowRegistry[callingWin.id];
  if (!windowRegistry) {
    callingWin = null;
    return;
  }

  if (callingWin) {
    const syncShow = SyncShow.find((x) => x.id === callingWin?.id);
    if (!syncShow) {
      callingWin.show();
      callingWin.focus();
    } else {
      syncShow.readyToShow = true;
      if (SyncShow.every((x) => x.readyToShow)) showApp();
    }
    // Prompt for CipherKeys when encrypted modules with no keys, or
    // incorrect keys, are installed.
    if (
      windowRegistry.type === 'xulswordWin' &&
      Object.values(CipherKeyModules).some((m) => !m.numBooks)
    )
      publishSubscription(
        'modulesInstalled',
        { renderers: { type: 'xulswordWin' } },
        {
          ...clone(C.NEWMODS),
          nokeymods: getCipherFailConfs(),
        },
      );

    callingWin = null;
  }
});

ipcMain.on(
  'log',
  (_e: IpcMainEvent, type: LogLevel, windowID: string, json: string) => {
    const unk = JSON_parse(json);
    if (unk && Array.isArray(unk)) {
      log[type](windowID, ...(unk as unknown[]));
    } else log[type](windowID, unk);
  },
);

const openXulswordWindow = () => {
  const windowsDidClose = Prefs.getBoolPref(`global.WindowsDidClose`);
  const openOnStartup = Prefs.getComplexValue(
    'OpenOnStartup',
    'windows',
  ) as typeof S.windows.OpenOnStartup;
  Prefs.setBoolPref(`global.WindowsDidClose`, false);
  Prefs.deleteUserPref(`OpenOnStartup`, 'windows');
  Prefs.setComplexValue(`OpenWindows`, {}, 'windows');

  const xulswordWindow = BrowserWindow.fromId(
    Window.open({
      type: 'xulswordWin',
      typePersistBounds: true,
      saveIfAppClosed: false, // main win doesn't use OpenOnStartup pref when starting
      options: {
        title: ProgramTitle,
        fullscreenable: true,
        ...C.UI.Window.large,
      },
    }),
  );

  if (!xulswordWindow) {
    return null;
  }

  SyncShow.push({ id: xulswordWindow.id, readyToShow: false });

  const menuBuilder = new MainMenuBuilder(xulswordWindow);
  menuBuilder.buildMenu();

  validateModulePrefs(Window);

  const BuildInfo = `${app.getName()} ${app.getVersion()} (${
    i18n.language
  }) ${process.platform}-${process.arch}, el:${process.versions.electron}, ch:${
    process.versions.chrome
  }`;
  log.info(BuildInfo);
  Data.write(BuildInfo, 'buildInfo');

  const xswinDoOnClose: Array<() => void> = [];
  // addBookmarkTransaction must be before pushPrefsToMenu for undo/redo enable to work.
  xswinDoOnClose.push(
    Subscription.subscribe.prefsChanged(addBookmarkTransaction),
  );
  xswinDoOnClose.push(Subscription.subscribe.prefsChanged(pushPrefsToWindows));
  xswinDoOnClose.push(Subscription.subscribe.prefsChanged(pushPrefsToMenu));
  // The View menu's module type icons are drawn in the skin's tab colors.
  xswinDoOnClose.push(
    Subscription.subscribe.prefsChanged((_winid, store, key) => {
      if (store === 'prefs' && key === 'global.skin')
        menuBuilder.buildMenu(true);
    }),
  );
  xswinDoOnClose.push(
    Subscription.subscribe.resetMain(() => {
      LibSword.quit();
      Cache.clear();
      LibSword.init(
        Prefs.getComplexValue(
          'moduleManager.repositories',
        ) as ManagerStatePref['repositories'],
      );
      validateModulePrefs(Window);
      menuBuilder.buildMenu(true);
    }),
  );
  xswinDoOnClose.push(
    Subscription.subscribe.modulesInstalled(
      (newmods: NewModulesType, callingWinID?: number) => {
        if (callingWinID) {
          publishSubscription(
            'setControllerState',
            { renderers: { id: callingWinID } },
            { progress: 'indefinite' },
            false,
          );
        }
        const newErrors = newmods.reports.map((r) => r.error).filter(Boolean);
        const newWarns = newmods.reports.map((r) => r.warning).filter(Boolean);
        const modstr = (['modules', 'audio', 'bookmarks', 'fonts'] as const)
          .map((type) => {
            const ms = newmods[type];
            const strings =
              typeof ms[0] === 'string'
                ? ms
                : ms.map((c) => (c as SwordConfType).module);
            let s = (type === 'modules' ? 'sword' : type) + ' module(s)';
            if (['bookmarks', 'fonts'].includes(type)) s = type;
            return strings.length
              ? `${strings.length} ${s}: ${strings.join(', ')}`
              : '';
          })
          .filter(Boolean)
          .join('. ');
        if (newErrors.length) {
          log.error(
            `Installed with errors: ${modstr}\n${newErrors.slice(0, 10).join('\n')}`,
          );
        } else if (newWarns.length) {
          log.warn(
            `Installed with warnings: ${modstr}\n${newWarns.slice(0, 10).join('\n')}`,
          );
        } else if (modstr.length) {
          log.info(`Installed SUCCESSFULLY: ${modstr}`);
        }
        newmods.modules.forEach((m) => {
          DiskCache.delete(null, m.module);
        });
        Subscription.publish.resetMain();
        newmods.nokeymods = getCipherFailConfs();
        newmods.modules = newmods.modules.filter(
          (nmconf) =>
            !newmods.nokeymods.some(
              (nkconf) => nkconf.module === nmconf.module,
            ),
        );
        preferNewLocaleFeatureModules(newmods.modules.map((c) => c.module));
        if (callingWinID) {
          // At this point, all windows' modules have been checked and updated to
          // reference only installed modules. We just need to add new tabs and
          // new modules to panels.
          if (callingWinID === xulswordWindow.id) {
            if (G)
              Prefs.mergeValue(
                'xulsword',
                getModuleChange(
                  newmods.modules.map((c) => c.module),
                  Prefs.getComplexValue('xulsword') as typeof S.prefs.xulsword,
                  null,
                ),
                'prefs',
                false,
                true,
              );
          }

          setTimeout(() => {
            publishSubscription(
              'modulesInstalled',
              { renderers: { id: callingWinID } },
              newmods,
            );
          }, 1);
        }
        Window.modal([{ modal: 'off', window: 'all' }]);
        // Wait until after reset before using Prefs, or renderers will throw.
        const nasi = Prefs.getComplexValue(
          'global.noAutoSearchIndex',
        ) as typeof S.prefs.global.noAutoSearchIndex;
        newmods.modules.forEach((m) => {
          if (nasi.includes(m.module)) {
            nasi.splice(nasi.indexOf(m.module), 1);
          }
        });
        Prefs.setComplexValue('global.noAutoSearchIndex', nasi);
        LibSword.startBackgroundSearchIndexer(
          C.UI.Search.backgroundIndexerStartupWait,
        ).catch((er) => {
          log.error(er);
        });
      },
    ),
  );

  // Windows menus follow nativeTheme, whose dark state changes with the skin
  // or the system theme, so rebuild the menu for its menuIcon()s to match.
  if (process.platform === 'win32') {
    const rebuildMenu = () => menuBuilder.buildMenu(true);
    nativeTheme.on('updated', rebuildMenu);
    xswinDoOnClose.push(() => nativeTheme.off('updated', rebuildMenu));
  }

  xulswordWindow.once('ready-to-show', releaseGtkTheme);

  xulswordWindow.on(
    'ready-to-show',
    () =>
      void LibSword.startBackgroundSearchIndexer(
        C.UI.Search.backgroundIndexerStartupWait,
      ).catch((er) => log.error(er)),
  );

  xulswordWindow.on('close', () => {
    // Persist open windows for the next restart
    const openWindows = Prefs.getComplexValue(
      'OpenWindows',
      'windows',
    ) as Record<string, WindowDescriptorPrefType>;
    Prefs.setComplexValue(
      `OpenOnStartup`,
      keep(
        openWindows,
        Object.keys(openWindows).filter((k) => openWindows[k].saveIfAppClosed),
      ),
      'windows',
    );
    // Close all other open windows
    BrowserWindow.getAllWindows().forEach((w) => {
      if (w !== xulswordWindow) w.close();
    });
    xswinDoOnClose.forEach((dispose) => {
      dispose();
    });

    Prefs.setBoolPref(`global.WindowsDidClose`, true);

    Cache.clear();
  });

  xulswordWindow.on('closed', () => {
    log.verbose('xulsword window closed...');
  });

  if (windowsDidClose) {
    Object.values(openOnStartup).forEach((w) => {
      if ('type' in w) {
        const id = Window.open(w as WindowDescriptorType);
        SyncShow.push({ id, readyToShow: false });
      }
    });
    // After 20 seconds show all windows even if they're not ready yet.
    setTimeout(() => {
      showApp();
    }, 20000);
  }

  return xulswordWindow;
};

// Return the program locale for a system language tag, or undefined if there
// is none. The longest leading part of the tag that is a locale code wins, so
// uz-Cyrl-UZ gives uz-Cyrl and ru-RU gives ru. Otherwise the first locale of
// the same base language is used, so uz-UZ gives uz-Latn and ky gives ky-Cyrl.
function localeOfSystemLanguage(tag: string): string | undefined {
  const codes = C.Locales.map((l) => l[0] as string);
  const parts = tag.split(/[-_]/);
  for (let n = parts.length; n > 0; n -= 1) {
    const sub = parts.slice(0, n).join('-').toLowerCase();
    const code = codes.find((c) => c.toLowerCase() === sub);
    if (code) return code;
  }
  const base = parts[0].toLowerCase();
  return codes.find((c) => c.replace(/-.*$/, '').toLowerCase() === base);
}

const init = async () => {
  if (Build.isDevelopment) {
    (devToolsInstaller as any)(REACT_DEVELOPER_TOOLS)
      .then((name: string) => log.verbose(`Added Extension:  ${name}`))
      .catch((er: any) => log.error(er));
  }

  let lng = Prefs.getCharPref('global.locale');
  if (!lng) {
    // Choose a starting locale based on the host machine's system language.
    const plangs = app.getPreferredSystemLanguages();
    log.info(`App locale is not set. Preferred system languages are: `, plangs);
    lng = plangs.map((l) => localeOfSystemLanguage(l)).find(Boolean) || 'ru';
    log.info(`Choosing language: ${lng}`);
    Prefs.setCharPref('global.locale', lng);
    // Set the starting moduleManager language selection
    const codes = Prefs.getComplexValue(
      'moduleManager.language.selection',
    ) as ManagerStatePref['language']['selection'];
    if (!codes.length) {
      Prefs.setComplexValue('moduleManager.language.selection', [
        lng.replace(/-.*$/, ''),
      ]);
    }
  }

  await i18n
    .use(i18nBackendMain)
    .init({
      lng,
      fallbackLng: C.FallbackLanguage[lng] || ['en'],
      supportedLngs: AvailableLanguages,
      preload: AvailableLanguages,

      ns: ['xulsword', 'xulsword4', 'branding', 'config', 'books', 'numbers'],
      defaultNS: 'xulsword',

      debug: false,

      backend: {
        // path where resources get loaded from
        loadPath: `${Dirs.path.xsAsset}/locales/{{lng}}/{{ns}}.json`,
        // path to post missing resources
        addPath: `${Dirs.path.xsAsset}/locales/{{lng}}/{{ns}}.missing.json`,
        // jsonIndent to use when storing json files
        jsonIndent: 2,
      },
      saveMissing: Build.isDevelopment,
      saveMissingTo: 'current',

      react: {
        useSuspense: false,
      },

      interpolation: {
        escapeValue: false, // not needed for react as it escapes by default
      },

      keySeparator: false,
    })
    .catch((e) => {
      log.error(e);
    });

  // If there are no tabs, choose a Bible and a location from the installed modules,
  // (preferring the locale language), and show that tab.
  const xulsword = Prefs.getComplexValue('xulsword') as typeof S.prefs.xulsword;
  const { tabs } = xulsword;
  if (G && tabs.every((tb) => !tb?.length)) {
    const modules = sortTabsByLocale(getTabs().map((t) => t.module));
    if (modules[0]) {
      getPanelChange(
        {
          whichModuleOrLocGB: modules,
          maintainWidePanels: true,
          maintainPins: false,
        },
        xulsword,
        null,
      );
      Prefs.mergeValue('xulsword', xulsword);
    }
  }

  ProgramTitle = localizeString('i18n:program.title', null);

  // The Microsoft Store updates its own installs (process.windowsStore).
  if (Prefs.getBoolPref('global.InternetPermission') && !process.windowsStore) {
    autoUpdater.logger = log;
    autoUpdater
      .checkForUpdatesAndNotify({
        title: ProgramTitle,
        body: i18n.t('updater.message.body', { v1: '' }),
      })
      .catch((er) => {
        log.error(er);
      });
  }

  // Do this in the background...
  getSystemFonts().catch((er) => {
    log.error(er);
  });

  log.errorHandler.startCatching({
    showDialog: false,
    onError({ createIssue, error, processType, versions }) {
      if (!Build.isDevelopment && !error.message.includes('net::ERR')) {
        dialog
          .showMessageBox({
            title: i18n.t('error-detected', { v1: 'Report' }),
            message: error.message,
            detail: error.stack,
            type: 'error',
            buttons: ['Ignore', 'Report', 'Exit'],
          })
          .then((result) => {
            if (result.response === 1 && createIssue) {
              createIssue(
                'https://github.com/JohnAustinDev/xulsword/issues/new',
                {
                  title: `Error report for ${versions?.app || 'unknown'} ${Data.read('buildInfo')}`,
                  body:
                    `Error:\n\`\`\`${error.stack}\n\`\`\`\n` +
                    `OS: ${versions?.os || 'unknown'}\n` +
                    `ProcessType: ${processType}`,
                },
              );
              return result;
            }
            if (result.response === 2) {
              app.quit();
            }
            return result;
          })
          .catch((err) => {
            log.error(err);
          });
      }
    },
  });

  // These user Pref compatibility updates may eventually be removed once they are
  // no longer relevant.
  // - moduleManager.repositories.xulsword was moved from branding to defaultPrefs
  //   in 4.0.10-alpha.5
  if (
    (
      Prefs.getComplexValue(
        'moduleManager.repositories.xulsword',
      ) as typeof S.prefs.moduleManager.repositories.xulsword
    ).length === 0
  ) {
    log.info(`Applying pref update to: moduleManager.repositories.xulsword`);
    Prefs.setComplexValue(
      'moduleManager.repositories.xulsword',
      S.prefs.moduleManager.repositories.xulsword,
    );
  }
  // - moduleManager.module.columns[13] heading was changed in 4.0.10-alpha.5
  const columns = Prefs.getComplexValue(
    'moduleManager.module.columns',
  ) as typeof S.prefs.moduleManager.module.columns;
  if (columns[13].heading.startsWith('icon:')) {
    log.info(`Applying pref update to: moduleManager.module.columns[13]`);
    // eslint-disable-next-line prefer-destructuring
    columns[13] = S.prefs.moduleManager.module.columns[13];
    Prefs.setComplexValue('moduleManager.module.columns', columns);
  }
  // prefs.(moduleManager | removeModule).[repository | module].selection
  // changed from RowSelection to string[] in 4.1.0
  (['moduleManager', 'removeModule'] as const).forEach((id) => {
    (['repository', 'module'] as const).forEach((tableName) => {
      const k = `${id}.${tableName}.selection`;
      const v = Prefs.getComplexValue(k) as string[] | RowSelection;
      if (v.length && typeof v[0] !== 'string') {
        log.info(`Applying pref update to: ${k}`);
        Prefs.setComplexValue(k, [] as string[]);
      }
    });
  });
  // Genbk audio for version 4.0 until 4.2 did not have ChapterZeroIsIntro set
  // to true, while new IBT audio does, so update any installed genbk audio.
  // This code could safely be removed after all users have run their 4.2+
  // xulsword once.
  if (!Prefs.has('global.ChapterZeroIsIntro', 'boolean')) {
    Prefs.setBoolPref('global.ChapterZeroIsIntro', true);
    const update = (dir: LocalFile) => {
      dir.directoryEntries.forEach((leafName) => {
        const m = leafName.match(/^(\d\d\d)( .*)?$/);
        if (m) {
          const f = dir.clone().append(leafName);
          f.rename(`${pad(Number(m[1]) + 1, 3, 0)}${m[2]}`);
          if (f.isDirectory()) update(f);
        }
      });
    };
    const updated = Object.entries(getAudioConfs())
      .map((e) => {
        const [audiocode, conf] = e;
        const { AudioChapters } = conf;
        if (
          AudioChapters &&
          !isAudioVerseKey(AudioChapters) &&
          !conf.ChapterZeroIsIntro
        ) {
          const confFile = Dirs.xsAudio.append('mods.d').append(conf.filename);
          const moddir = Dirs.xsAudio.append('modules').append(audiocode);
          if (confFile.exists() && moddir.exists()) {
            const conf = parseSwordConf(confFile);
            if (conf) {
              update(moddir);
              let str = confFile.readFile();
              str = str.replace(/^ChapterZeroIsIntro\b.*$/m, '');
              str += `\nChapterZeroIsIntro=true\n`;
              const audioChapters = scanAudio(Dirs.xsAudio.path, conf.DataPath);
              str = str.replace(
                /^AudioChapters\b.*$/m,
                `AudioChapters=${JSON_stringify(audioChapters)}`,
              );
              confFile.writeFile(str);
              return conf.module;
            }
          }
        }
        return '';
      })
      .filter(Boolean);
    if (updated.length) {
      Cache.clear('getAudioConfs');
      log.info(
        `Updated ${updated.length} general book audio module(s) ChapterZeroIsIntro.`,
      );
    }
  }
};

app.on('will-quit', () => {
  // Write all prefs to disk when app closes
  Prefs.writeAllStores();
  DiskCache.writeAllStores();
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    appSubscriptions.forEach((dispose) => {
      dispose();
    });
    LibSword.quit();
    log.info(`Exiting...`);
    app.quit();
  }
});

// True once startup has opened the first xulsword window.
let started = false;

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open. But macOS
  // also sends activate when the dock icon is clicked again during launch,
  // before init() is done, and opening a window then breaks startup.
  if (started && !WindowRegistry.some((wd) => wd && wd.type === 'xulswordWin'))
    openXulswordWindow();
});

app
  .whenReady()
  .then(async () => {
    await init();
  })
  .then(() => {
    if (!(Build.isDevelopment && C.DevSplash === 1)) {
      Window.open({
        type: 'splashWin',
        notResizable: true,
        options:
          Build.isDevelopment && C.DevSplash === 2
            ? {
                title: ProgramTitle,
                width: 500,
                height: 400,
              }
            : {
                title: ProgramTitle,
                width: 500,
                height: 375,
                alwaysOnTop: true,
                frame: false,
                transparent: true,
                backgroundColor: '#FFFFFF00',
              },
      });
    }
    const xulswordWindow = openXulswordWindow();
    started = true;
    return xulswordWindow;
  })
  .catch((e) => {
    throw e.stack;
  });
