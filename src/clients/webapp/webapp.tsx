import React from 'react';
import {
  isFallbackLocale,
  setGlobalPanels,
  validateModulePrefs,
} from '../../common.ts';
import { sanitizeHTML } from '../../sanitizeHTML.ts';
import S from '../../defaultPrefs.ts';
import C from '../../constant.ts';
import { cachePreload } from '../common.ts';
import log from '../log.ts';
import { getRootElement, getStyleParent } from '../rootNode.ts';
import renderToRoot from '../controller.tsx';
import Xulsword from '../components/xulsword/xulsword.tsx';
import { wheelPagePanel } from '../components/atext/zversekey.ts';
import socketConnect from '../web-preload.ts';
import Prefs, { disablePrefsStorage } from '../web-prefs.ts';
import {
  writeSettingsToPrefsStores,
  getComponentSettings,
  getReactComponents,
} from '../web-common.ts';
import defaultSettings, {
  BibleBrowserData,
  setDefaultBibleBrowserPrefs,
} from './defaultSettings.ts';
import './shadowRoot.scss';
import './webapp.css';

import type {
  FallbackLocaleType,
  PrefRoot,
  PrefValue,
} from '../../type.ts';

window.WebAppClient = 'BibleBrowser';

const socket = socketConnect(
  Number(process.env.WEBAPP_PORT),
  process.env.WEBAPP_DOMAIN,
);

// Without wheelCapture the web-app, depending on the client, could see either
// 'wheel' or 'scroll' (or both) React Synthetic Events. So for simplicity,
// the web-app will only see 'scroll' events and Electron will only see 'wheel'
// events ('scroll' in atextH.ts is only handled if isWebApp is true). The
// exception is multi-column panels whose pages are turned by the wheel: these
// don't scroll, so the web-app sees their 'wheel' events just as Electron does.
const wheelCapture = (e: React.SyntheticEvent<any>): void => {
  if (Build.isWebApp && !wheelPagePanel(e.target)) e.stopPropagation();
};

// A wheel which turns pages must not scroll the document as well. React's
// wheel listeners are passive, so this takes a non-passive listener, which
// captures the event before its propagation is stopped by a handler. And the
// listener is on the document, so e.target is retargeted to the shadow host
// when the web-app is in a shadow root. composedPath() still starts from the
// real target.
document.addEventListener(
  'wheel',
  (e: WheelEvent) => {
    const [target] = e.composedPath();
    if (wheelPagePanel(target)) e.preventDefault();
  },
  { capture: true, passive: false },
);

// Return the --color-primary that the web-app's custom CSS gives its #root, or
// '' if it gives none. The custom CSS is applied to a stand-in #root in a
// hidden shadow root, so it does not style the host page.
function customPrimaryColor(customStyle: Element): string {
  const probe = document.createElement('div');
  probe.style.display = 'none';
  const shadow = probe.attachShadow({ mode: 'open' });
  const root = document.createElement('div');
  root.id = 'root';
  root.className = 'bibleBrowser isWebApp';
  if (document.documentElement.classList.contains('ownsDocument'))
    root.classList.add('ownsDocument');
  shadow.appendChild(customStyle.cloneNode(true));
  shadow.appendChild(root);
  document.body.appendChild(probe);
  const color = getComputedStyle(root).getPropertyValue('--color-primary');
  probe.remove();
  return color.trim();
}

// connect is called even on reconnect, so only initialize once.
let initialized = false;

socket.on('connect', () => {
  const bibleBrowserComps = getReactComponents(document).filter(
    (x) => x.dataset.reactComponent === 'bibleBrowser',
  );
  if (bibleBrowserComps.length > 1) {
    // NOTE: Single instance limitation is from xulsword's controller.tsx,
    // which was originally designed to control a whole window. Multiple
    // bibleBrowser instances may be supported with at least these changes:
    // - Shadow DOM becomes attached to instance rather than #root.
    // - Prefs id in this file must include the instance id, and this prefs
    //   object must be passed to and utilized by each xulsword instance.
    // - rootNode.ts must be modified to handle instance id.
    // - Window and xulsword effects must be separated in controller.tsx.
    log.error('Only one Browser Bible component per document is supported.');
  } else if (!initialized) {
    initialized = true;

    const [bibleBrowserComp] = bibleBrowserComps;
    const { settings, langcode } = getComponentSettings(
      bibleBrowserComp,
      defaultSettings,
    ) as BibleBrowserData;
    setDefaultBibleBrowserPrefs(settings.prefs);

    // Since servers do not receive URL fragments from browsers, URL
    // fragments cannot be handled by the server, so handle now.
    if (
      window.location.href.endsWith('#sv') ||
      frameElement?.ownerDocument?.defaultView?.location.href.endsWith('#sv')
    ) {
      settings.prefs.xulsword.scroll = { verseAt: 'center' };
    }

    // Custom CSS, added once rendering begins, since it styles the web-app
    // and so belongs in its shadow root (see renderToRoot()).
    const { css } = settings;
    let customStyle: Element | null = null;
    if (css) {
      const style = document.createElement('div');
      // style must be a child of div to pass through the sanitizer.
      sanitizeHTML(style, `<div><style>${css}</style></div>`);
      customStyle = style.firstElementChild?.firstElementChild ?? null;
    }

    // Give the loading spinner, which is on the host page's #root (see
    // head.css), the web-app's primary color set by the custom CSS.
    if (customStyle) {
      const color = customPrimaryColor(customStyle);
      if (color)
        document
          .getElementById('root')
          ?.style.setProperty('--loader-color', color);
    }

    // DETERMINATION OF INITIAL BIBLE BROWSER STATE:
    // Initial xulsword state is set by xulsword's getStatePref() system.
    // Initial user prefs must be saved before renderToRoot() is run. The
    // writeSettingsToPrefsStores() function does this by combining xulsword
    // default prefs, user prefs for the storage ID, and server settings. These
    // are combined in the order specified by the ID as follows:
    //
    //  storage ID
    //   none        -User prefs are NOT PERSISTENT between page reloads, so
    //                xulsword default prefs and data settings alone will
    //                determine the initial state.
    //   <ID>        -Same as 'before:<ID>'
    //   before:<ID> -Order is xulsword default prefs, followed by user prefs
    //                for this storage ID (if they exist) then server
    //                settings. Therefore server settings will override user
    //                prefs when determining the initial state. But see
    //                EXCEPTIONS below.
    //   after:<ID>  -Order is xulsword default prefs, followed by server
    //                settings, then user prefs for this storage ID (if they
    //                exist). Therefore once a user pref has been set (upon
    //                first load) it will be used to determine initial state
    //                when this storage ID is used. But see EXCEPTIONS below.
    let { storageId } = settings;
    let applyUserPrefs: 'before' | 'after' | 'none' =
      storageId === 'none' ? 'none' : 'before';
    const keywords = storageId.match(/^(before|after|none):/);
    if (keywords) {
      applyUserPrefs = keywords[1] as 'before' | 'after' | 'none';
      storageId = storageId.substring(applyUserPrefs.length + 1);
      if (applyUserPrefs === 'none') storageId = 'none';
    }
    let preExistingPrefs = false;
    if (storageId !== 'none') {
      Prefs.setStorageId(storageId);
      if (!Prefs.storeExists('prefs', storageId)) {
        applyUserPrefs = 'before';
      } else preExistingPrefs = true;
    } else disablePrefsStorage();
    // EXCEPTIONS to storage ID rules:
    if (applyUserPrefs === 'after') {
      // These user prefs cannot be changed by the user. Perhaps there is no UI
      // to do so. But they will nevertheless take on default values upon first
      // load. Server settings should always override them to insure a xulsword
      // default value will not permanently override both the user and server
      // settings.
      (
        [
          'global.locale',
          'global.fontSize',
          'global.variants',
          'xulsword.place',
        ] as const
      ).forEach((pref) => {
        let sv = settings.prefs;
        pref.split('.').forEach((p) => {
          if (sv && typeof sv === 'object' && p in sv && (sv as any)[p]) {
            sv = (sv as any)[p];
          }
        });
        if (sv !== settings.prefs) Prefs.setComplexValue(pref, sv);
      });
    } else if (preExistingPrefs && applyUserPrefs === 'before') {
      // The server should never be able to change user choices for these prefs
      // So for each storageId, once the user has had a chance to set these
      // prefs, they can only be changed by the user. However they can
      // effectively be updated by the server by changing the storageId.
      (['xulsword.audio.tracking', 'xulsword.showControls'] as const).forEach(
        (pref) => {
          let pv: PrefValue | null = null;
          const pkeys = pref.split('.');
          const root = pkeys.shift() as keyof typeof settings.prefs;
          try {
            pv = Prefs.getComplexValue(root, 'prefs') as PrefRoot;
          } catch (er) {
            log.error(er);
          }
          let setting: any = settings.prefs[root];
          pkeys.forEach((p, i, a) => {
            if (pv && typeof pv === 'object' && p in pv && (pv as any)[p]) {
              if (i === a.length - 1) setting[p] = (pv as any)[p];
              else {
                pv = (pv as any)[p];
                if (!(p in setting)) setting[p] = {};
                setting = setting[p];
              }
            }
          });
        },
      );
    }
    writeSettingsToPrefsStores(settings, applyUserPrefs);

    // Must check and set final global.locale before callBatchThenCache.
    // Only locales marked as webapp locales in C.Locales may be used.
    const isWebappLocale = (l: string) =>
      C.Locales.some((x) => x[0] === l && x[3]);
    let locale = Prefs.getCharPref('global.locale');
    if (!locale || !isWebappLocale(locale)) {
      locale = langcode && isWebappLocale(langcode) ? langcode : 'en';
      Prefs.setCharPref('global.locale', locale);
    }
    // global.fallbackLocale must be one of C.FallbackLocales (see
    // C.LocalePreferredFeature).
    let fallbackLocale: FallbackLocaleType = 'en';
    if (isFallbackLocale(langcode)) fallbackLocale = langcode;
    else if (langcode && langcode in C.FallbackLanguage)
      fallbackLocale = C.FallbackLanguage[langcode];
    else if (locale in C.FallbackLanguage)
      fallbackLocale = C.FallbackLanguage[locale];
    Prefs.setCharPref('global.fallbackLocale', fallbackLocale);

    // Determine the number of panels to show initially. If runtime is narrow
    // screen and server settings show a single text, reduce the initial
    // number of panels to 1.
    let maxPanels = Math.ceil(window.innerWidth / 300);
    if (maxPanels < 2) maxPanels = 2;
    const panels = Prefs.getComplexValue(
      'xulsword.panels',
    ) as typeof S.prefs.xulsword.panels;
    const forceSinglePanel =
      window.innerWidth <= C.UI.WebApp.mobileW &&
      panels.length > 1 &&
      [...new Set(panels)].filter(Boolean).length === 1;
    let numPanels = forceSinglePanel ? 1 : panels.length;
    if (numPanels > maxPanels) numPanels = maxPanels;

    cachePreload(locale)
      .then(() => {
        setDefaultBibleBrowserPrefs(Prefs);
        setGlobalPanels(Prefs, numPanels);
        validateModulePrefs();
        renderToRoot(<Xulsword onWheelCapture={wheelCapture} />, {
          rootCssClass: 'bibleBrowser',
          onload: () => {
            if (customStyle) getStyleParent().appendChild(customStyle);
            document.querySelector('#root')?.classList.add('finished-loading');
          },
        }).catch((er) => {
          log.error(er);
        });
      })
      .catch((er) => log.error(er));
  }
});

// When running in an iframe on a page with bibleBrowserParent.js, the parent
// tells this document whether to use 'auto-height' styling. Request the mode
// too, in case the parent's message was sent before this listener existed.
if (window.parent !== window) {
  const heightModes = ['auto-height'];
  window.addEventListener('message', (e) => {
    if (
      e.source === window.parent &&
      e.data?.type === 'iframeHeightMode' &&
      heightModes.includes(e.data.mode)
    ) {
      const html = document.documentElement;
      html.classList.remove(...heightModes);
      if (heightModes.includes(e.data.mode)) html.classList.add(e.data.mode);
    }
  });
  window.parent.postMessage({ type: 'iframeHeightModeRequest' }, '*');
}
