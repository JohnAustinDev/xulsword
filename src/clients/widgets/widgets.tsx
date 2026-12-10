import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import socketConnect from '../web-preload.ts';
import {
  writeSettingsToPrefsStores,
  getComponentSettings,
  getReactComponents,
} from '../web-common.ts';
import C from '../../constant.ts';
import { isFallbackLocale } from '../../common.ts';
import { cachePreload } from '../common.ts';
import log from '../log.ts';
import { ignoreMouseRightClick, setRootNode } from '../rootNode.ts';
import Prefs from '../web-prefs.ts';
import WidgetVK from './widgetVK.tsx';
import WidgetOR from './widgetOR.tsx';
import WidgetMenulist from './widgetMenulist.tsx';
import defaultSettings from './defaultSettings.ts';

import type { ComponentData } from '../web-common.ts';

window.WebAppClient = 'Widgets';

// Widgets render into the page itself, rather than into a shadow root as
// renderToRoot() does, so their stylesheets go to the document.
setRootNode(document);

const socket = socketConnect(
  Number(process.env.WEBAPP_PORT),
  process.env.WEBAPP_DOMAIN,
);

const widgets = getReactComponents(document).filter((c) =>
  ['selectOR', 'selectVK', 'selectMenulist'].includes(
    c.dataset.reactComponent || '',
  ),
);
if (widgets.length) {
  let initialized = false;
  socket.on('connect', () => {
    // connect is called even on reconnect, so only init widgets once.
    if (!initialized) {
      initialized = true;

      let locale = '';
      const settings = getComponentSettings(widgets[0], defaultSettings);
      if (settings?.langcode) ({ langcode: locale } = settings);
      writeSettingsToPrefsStores({}, 'none'); // sets default prefs
      if (!locale || !C.Locales.some((x) => x[0] === locale)) locale = 'en';
      Prefs.setCharPref('global.locale', locale);
      const fallback = isFallbackLocale(locale)
        ? locale
        : (C.FallbackLanguage[locale] ?? 'en');
      Prefs.setCharPref('global.fallbackLocale', fallback);

      cachePreload(locale, [
        ['Full publication', { ns: 'widgets' }],
        ['introduction.label', { ns: 'xulsword' }],
      ])
        .then(() => {
          widgets.forEach((widget) => {
            const { id: compid } = widget;
            const settings = getComponentSettings(
              widget,
              defaultSettings,
            ) as ComponentData;
            const { component } = settings;
            ignoreMouseRightClick(widget);
            switch (component) {
              case 'selectVK': {
                createRoot(widget).render(
                  <StrictMode>
                    <WidgetVK compid={compid} settings={settings} />
                  </StrictMode>,
                );
                break;
              }
              case 'selectOR': {
                createRoot(widget).render(
                  <StrictMode>
                    <WidgetOR compid={compid} settings={settings} />
                  </StrictMode>,
                );
                break;
              }
              case 'selectMenulist': {
                createRoot(widget).render(
                  <StrictMode>
                    <WidgetMenulist compid={compid} settings={settings} />
                  </StrictMode>,
                );
                break;
              }
              default:
                log.error(`Unknown widget type '${component}'`);
            }
          });
        })
        .catch((er) => log.error(er));
    }
  });
}
