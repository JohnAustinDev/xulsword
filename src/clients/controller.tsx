import React, { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Intent,
  PortalProvider,
  ProgressBar,
  Spinner,
  Tag,
} from '@blueprintjs/core';
import { G } from './G.ts';
import Subscription from '../subscription.ts';
import { JSON_stringify, randomID, stringHash } from '../common.ts';
import { sanitizeHTML } from '../sanitizeHTML.ts';
import Cache from '../cache.ts';
import C from '../constant.ts';
import DynamicStyleSheet from './style.ts';
import keepNativeSelectWidths from './selectWidths.ts';
import ContextData from './contextData.ts';
import {
  preventDefault,
  printSkinClass,
  setGlobalSkin,
  windowArguments,
} from './common.ts';
import {
  getPortalContainer,
  getRootElement,
  getRootNode,
  ignoreMouseRightClick,
  setRootNode,
} from './rootNode.ts';
import log from './log.ts';
import {
  delayHandler,
  xulCaptureEvents,
  addClass,
  XulProps,
} from './components/libxul/xul.tsx';
import Print, { PrintContainer } from './components/print/print.tsx';
import { Hbox } from './components/libxul/boxes.tsx';
import Search, { SearchProps } from './components/search/search.tsx';
import PrintPassage from './components/printPassage/printPassage.tsx';
import Dialog from './components/libxul/dialog.tsx';
import Spacer from './components/libxul/spacer.tsx';
import Button from './components/libxul/button.tsx';
import Label from './components/libxul/label.tsx';
import Textbox from './components/libxul/textbox.tsx';

// Global CSS imports
import 'normalize.css/normalize.css';
import '@blueprintjs/core/lib/css/blueprint.css';
import './global-htm.css';

import type { ReactElement, SyntheticEvent } from 'react';
import type {
  CipherKey,
  GType,
  ModalType,
  NewModulesType,
  WindowDescriptorPrefType,
} from '../type.ts';
import type S from '../defaultPrefs.ts';
import type { SubscriptionType } from '../subscription.ts';
import type { StyleType } from './style.ts';
import type { PrintPassageProps } from './components/printPassage/printPassage.tsx';

// This top level controller takes one or more components as children and
// provides window level services and communication for those components.
// Both controller props and defaultControllerState become state variables
// and so may be updated using Subscription.publish.setControllerState().

type CardTypes =
  | { name: 'search'; props: SearchProps }
  | { name: 'printPassage'; props: PrintPassageProps };

type ControllerProps = {
  resetOnResize: boolean;
  print: PrintOptionsType | null;
  children: ReactElement;
} & XulProps;

const defaultControllerState = {
  reset: '' as string,
  dialogs: [] as ReactElement[],
  card: null as CardTypes | null,
  modal: 'off' as ModalType,
  progress: -1 as number | 'indefinite',
};

export type ControllerState = Omit<
  ControllerProps,
  'children' | keyof XulProps
> &
  typeof defaultControllerState;

type ControllerStateObj = { [k in keyof ControllerState]: StateArray<k> };

// Key order must never change for React hooks to work!
const stateK = Object.keys(defaultControllerState) as Array<
  keyof typeof defaultControllerState
>;
const propsK: Array<keyof ControllerState> = ['resetOnResize', 'print'];
const stateKeys = propsK.concat(stateK) as Array<keyof ControllerState>;

type StateArray<M extends (typeof stateKeys)[number]> = [
  ControllerState[M],
  (a: ControllerState[M]) => void,
];

let descriptor: WindowDescriptorPrefType | null = null;
let dynamicStyleSheet: DynamicStyleSheet | null = null;
const delayHandlerThis = {};

// The window.history state object is shared by the controller (key
// 'controller') and the xulsword component (key 'xulsword'). Each writes
// only its own key and keeps any others.
window.addEventListener('popstate', (event) => {
  const controller = event.state?.controller as ControllerState | undefined;
  if (controller) Subscription.publish.setControllerState(controller, false);
});

function addStateToHistory(state: ControllerState) {
  const controllerState = {} as ControllerState;
  stateKeys.forEach((key) => {
    const v = state[key];
    (controllerState as any)[key] = v;
  });
  const { card } = controllerState;
  const { name } = card ?? {};
  const url = document.location.href + (name ? `/${name}` : '');
  if (!history.state?.controller) {
    history.replaceState(
      { ...history.state, controller: controllerState },
      '',
      url,
    );
  } else history.pushState({ controller: controllerState }, '', url);
}

let didFinishRenderTO: NodeJS.Timeout | null | undefined;
function didFinishRender() {
  if (descriptor?.fitToContent) {
    const rootElem = getRootElement();
    const [bodyElem] = Array.from(document.getElementsByTagName('body'));
    if (rootElem && bodyElem) {
      const b = bodyElem.getBoundingClientRect();
      if (b && Build.isElectronApp) {
        // Add 20 px, otherwise unnecessary scrollbars may appear.
        (G as GType).Window.setContentSize(b.width + 10, b.height + 10);
      }
      // Now that the window has been resized, remove the fitToContent
      // class so content will fill the window even if it shrinks.
      rootElem.classList.remove('fitToContent');
    }
  }
  if (Build.isElectronApp) window.IPC.send('did-finish-render');
  didFinishRenderTO = null; // never run this again
}

function Controller(props: ControllerProps) {
  const { children } = props;
  const s0 = { ...defaultControllerState, ...props };
  const s = {} as ControllerStateObj;
  stateKeys.forEach((me) => {
    s[me] = useState(s0[me]) as any;
  });

  // Print must be activated when printPassage card is shown.
  if (s.card[0] && s.card[0].name === 'printPassage' && !s.print[0]) {
    s.print[1]({ dialogEnd: 'close', pageable: true });
    return null;
  }

  const textbox: React.RefObject<HTMLInputElement | null> = React.createRef();

  // Run didFinishRender() one time.
  useEffect(() => {
    if (didFinishRenderTO !== null) {
      if (didFinishRenderTO) clearTimeout(didFinishRenderTO);
      didFinishRenderTO = setTimeout(didFinishRender, 100);
    }
  });

  // Customized selects keep the widths of native selects.
  useEffect(() => keepNativeSelectWidths(), []);

  // IPC component-reset setup:
  useEffect(() => {
    return window.IPC.on('component-reset', () => {
      setGlobalSkin(
        G.Prefs.getCharPref('global.skin') as typeof S.prefs.global.skin,
        !!s.print[0],
      );
      if (dynamicStyleSheet) {
        log.verbose(
          `Renderer reset (stylesheet, cache, component): ${descriptor?.id || 'unknown'}`,
        );
        const st = Build.isElectronApp
          ? ((G as GType).Data.read('stylesheetData') as StyleType)
          : undefined;
        dynamicStyleSheet.update(st);
        Cache.clear();
        s.reset[1](randomID());
      }
    });
  });

  // Modal overlay:
  useEffect(() => {
    return window.IPC.on('modal', (cssclass: ModalType) => {
      s.modal[1](cssclass);
    });
  });

  // Get Window State:
  useEffect(() => {
    return Subscription.subscribe.getControllerState(() => {
      return Object.entries(s).reduce((p, c) => {
        const [k, sa] = c as [keyof ControllerState, StateArray<any>];
        [(p as any)[k]] = sa;
        return p;
      }, {} as ControllerState);
    });
  });

  // Set Controller State:
  useEffect(() => {
    return Subscription.subscribe.setControllerState(
      (partialState, addToHistory) => {
        // The page being printed must keep BluePrint's light style, so the
        // skin is set up for print mode when print begins, and set back when
        // print ends (see setGlobalSkin).
        const wasPrint = !!s.print[0];
        const isPrint =
          typeof partialState.print === 'undefined'
            ? wasPrint
            : partialState.print !== null;
        if (wasPrint !== isPrint) {
          setGlobalSkin(
            G.Prefs.getCharPref('global.skin') as typeof S.prefs.global.skin,
            isPrint,
          );
        }
        const fullState = {} as ControllerState;
        stateKeys.forEach((me) => ([(fullState as any)[me]] = s[me]));
        if (addToHistory && !history.state?.controller)
          addStateToHistory(fullState);
        Object.entries(partialState).forEach((entry) => {
          const [sp, v] = entry;
          const S = sp as keyof ControllerState;
          let val = v as any;
          const [v0] = s[S];
          // If mergeValue is set, and both old and new values are objects,
          // then merge their keys to form the new value (useful for print).
          if (
            sp === 'print' &&
            val &&
            typeof val === 'object' &&
            v0 &&
            typeof v0 === 'object'
          ) {
            val = { ...v0, ...val };
          }
          (fullState as any)[S] = val;
          if (S === 'dialogs' || stringHash(v0) !== stringHash(val)) {
            if (S === 'reset')
              log.verbose(`Controller reset: ${JSON_stringify(partialState)}`);
            const setMe = s[S][1] as (a: any) => void;
            if (partialState.print !== null && S === 'reset') {
              setTimeout(() => setMe(val), 1);
            } else setMe(val);
          }
        });
        if (addToHistory) addStateToHistory(fullState);
      },
    );
  });

  // Progress meter:
  useEffect(() => {
    return window.IPC.on('progress', (prog: number, id?: string) => {
      if (!id) s.progress[1](prog);
    });
  });

  // IPC resize setup:
  useEffect(() => {
    if ((s.resetOnResize[0] || s.print[0]) && s.dialogs[0].length === 0) {
      return window.IPC.on('resize', () => {
        delayHandler(
          delayHandlerThis,
          () => {
            log.verbose(
              `Renderer reset (component): ${descriptor?.id || 'unknown'}`,
            );
            s.reset[1](randomID());
          },
          [],
          C.UI.Window.resizeDelay,
          'resizeTO',
        );
      });
    }
    return () => {};
  });

  // Publish arbitrary subscription:
  useEffect(() => {
    return window.IPC.on(
      'publish-subscription',
      (subscription: keyof SubscriptionType['publish'], ...args: unknown[]) => {
        Subscription.doPublish(subscription, ...args);
      },
    );
  });

  // Installer drag-and-drop setup: module files (.zip, .xsm) and bookmark
  // files (.xsb, .txt, .json) dropped onto the main or viewport window are
  // installed, and bookmark files dropped onto the bookmark manager are
  // imported. Other windows refuse dropped files, so Chromium will not
  // replace their content with a dropped file.
  useEffect(() => {
    if (!Build.isElectronApp) return;
    const { getPathForFile } = window;
    const root = document.getElementById('root');
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer?.types.includes('Files');
    const type = descriptor?.type ?? '';
    const bookmarksOnly = type === 'bmManagerWin';
    if (
      root &&
      getPathForFile &&
      (bookmarksOnly || ['xulswordWin', 'viewportWin'].includes(type))
    ) {
      const outline = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        s.modal[1]('outlined');
      };
      const normal = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (!root.contains(e.relatedTarget as Node | null)) s.modal[1]('off');
      };
      const install = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        s.modal[1]('off');
        const paths = Array.from(e.dataTransfer?.files ?? [])
          .map((f) => getPathForFile(f))
          .filter((p) => p && (!bookmarksOnly || /\.(json|xsb|txt)$/i.test(p)));
        if (paths.length) {
          const { Commands } = G as GType;
          (bookmarksOnly
            ? Commands.importBookmarks(paths)
            : Commands.installXulswordModules(paths)
          ).catch((er) => {
            log.error(er);
          });
        }
      };
      root.addEventListener('dragover', outline);
      root.addEventListener('dragleave', normal);
      root.addEventListener('drop', install);
      return () => {
        root.removeEventListener('dragover', outline);
        root.removeEventListener('dragleave', normal);
        root.removeEventListener('drop', install);
      };
    }
    const refuse = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    document.addEventListener('dragover', refuse);
    document.addEventListener('drop', refuse);
    return () => {
      document.removeEventListener('dragover', refuse);
      document.removeEventListener('drop', refuse);
    };
  }, [descriptor?.type]);

  // Modal warn/error/cipher-keys dialog on modulesInstalled:
  useEffect(() => {
    return Subscription.subscribe.modulesInstalled(
      (newmods: NewModulesType) => {
        setTimeout(
          () =>
            Subscription.publish.setControllerState({ progress: -1 }, false),
          1,
        );
        if (Build.isElectronApp) {
          const GT = G as GType;
          log.verbose(
            `Renderer reset (cache, stylesheet, component): ${descriptor?.id || 'unknown'}`,
          );
          const st = Build.isElectronApp
            ? (GT.Data.read('stylesheetData') as StyleType)
            : undefined;
          dynamicStyleSheet?.update(st);
          Cache.clear();
          s.reset[1](randomID());
          const dialog: ReactElement[] = [];
          const cipherKeys: CipherKey[] = [];
          const setCipherKey = () => {
            const k = cipherKeys.filter((ck) => ck.conf.module && ck.cipherKey);
            if (k.length && !s.dialogs[0].length) {
              GT.Module.setCipherKeys(k, descriptor?.id);
            }
          };
          const haserror = newmods.reports.some((r) => r.error);
          const haswarning = newmods.reports.some((r) => r.warning);
          // if (haserror) GT.Shell.beep();
          if (haserror || (Build.isDevelopment && haswarning)) {
            dialog.push(
              <Dialog
                className="modulesInstalled"
                body={
                  <>
                    {newmods.reports.slice(0, 10).map((r) =>
                      Object.entries(r).map((entry) => {
                        const [type, msg] = entry;
                        return (
                          <Tag
                            key={[type, stringHash(msg)].join('.')}
                            icon={type === 'error' ? 'error' : 'warning-sign'}
                            intent={
                              type === 'error' ? Intent.DANGER : Intent.WARNING
                            }
                            multiline
                          >
                            {msg}
                          </Tag>
                        );
                      }),
                    )}
                  </>
                }
                buttons={
                  <>
                    <Spacer flex="10" />
                    <Button
                      flex="1"
                      fill="x"
                      onPointerDown={() => {
                        s.dialogs[1](s.dialogs[0].splice(0, 1));
                      }}
                    >
                      {GT.i18n.t('ok.label')}
                    </Button>
                  </>
                }
              />,
            );
          }
          newmods.nokeymods.forEach((conf) => {
            dialog.push(
              <Dialog
                className="cipher-prompt"
                body={
                  <>
                    <div className={`head1 cs-${conf.module}`}>
                      {`${conf.module} ${conf.Version}`}
                    </div>
                    <div>{conf.Description?.locale}</div>
                    {!!conf.UnlockInfo?.locale && (
                      <div
                        className="publisher-msg"
                        dangerouslySetInnerHTML={{
                          // eslint-disable-next-line @typescript-eslint/naming-convention
                          __html: sanitizeHTML(conf.UnlockInfo?.locale),
                        }}
                      />
                    )}
                    <Label value={GT.i18n.t('cipherKey.prompt')} />
                    <Textbox maxLength="32" inputRef={textbox} />
                  </>
                }
                buttons={
                  <>
                    <Spacer flex="10" />
                    <Button
                      flex="1"
                      fill="x"
                      onPointerDown={() => {
                        cipherKeys.push({
                          conf,
                          cipherKey: textbox.current?.value ?? '',
                        });
                        s.dialogs[1](s.dialogs[0].splice(0, 1));
                        setCipherKey();
                      }}
                    >
                      {GT.i18n.t('ok.label')}
                    </Button>
                  </>
                }
              />,
            );
          });
          s.dialogs[1](dialog);
        }
      },
    );
  });

  const modal = s.print[0] ? 'dropshadow' : s.modal[0];
  const progressAndModalOverlay =
    s.progress[0] !== -1 || modal !== 'off' ? (
      <Hbox
        id="overlay"
        className={s.progress[0] !== -1 ? 'darkened' : modal}
        pack="center"
        align="center"
        {...xulCaptureEvents.reduce((p: any, c) => {
          p[c] = (ev: SyntheticEvent) => {
            preventDefault(ev);
            ev.stopPropagation();
          };
          return p;
        }, {})}
      >
        {s.progress[0] !== -1 && s.progress[0] !== 'indefinite' && (
          <div className="progress-container progressbar">
            <ProgressBar
              value={s.progress[0]}
              intent="primary"
              animate
              stripes
            />
          </div>
        )}
        {s.progress[0] !== -1 && s.progress[0] === 'indefinite' && (
          <div className="progress-container spinner">
            <Spinner intent={Intent.PRIMARY} />
          </div>
        )}
      </Hbox>
    ) : null;

  let content = children;
  let closeButton = <></>;
  if (s.card[0]) {
    closeButton = (
      <Button
        className="close-card-button"
        icon="cross"
        onPointerDown={() => history.back()}
      />
    );
    switch (s.card[0].name) {
      case 'search': {
        content = <Search {...addClass('searchCard card', s.card[0].props)} />;
        break;
      }
      case 'printPassage': {
        content = (
          <PrintPassage
            {...addClass('printPassageCard card', s.card[0].props)}
          />
        );
        break;
      }
    }
  }
  if (s.print[0]?.pageable)
    content = <PrintContainer>{content}</PrintContainer>;

  const root = (
    <>
      {progressAndModalOverlay}
      {s.dialogs[0].length > 0 && s.dialogs[0][0]}
      <div
        key={s.reset[0]}
        id="reset"
        onContextMenu={(e: React.SyntheticEvent) => {
          if (Build.isElectronApp) {
            if (!(G as GType).Data.has('contextData')) {
              (G as GType).Data.write(
                ContextData(e.target as HTMLElement),
                'contextData',
              );
            }
          }
        }}
      >
        {content}
      </div>
    </>
  );

  return (
    <PortalProvider
      portalContainer={getPortalContainer()}
      portalClassName={(s.print[0] && printSkinClass()) || undefined}
    >
      {closeButton}
      {s.print[0] ? <Print print={s.print[0]}>{root}</Print> : root}
    </PortalProvider>
  );
}

export type PrintOptionsType = {
  dialogEnd: 'cancel' | 'close';
  pageable?: boolean;
  printDisabled?: boolean;
  iframeFilePath?: string;
  direction?: 'ltr' | 'rtl' | 'auto';
};

export type RootOptionsType = {
  rootCssClass: string;
  resetOnResize: boolean;
  print: PrintOptionsType | null;
  onload: (() => void) | null;
  onunload: (() => void) | null;
};

export default async function renderToRoot(
  component: ReactElement,
  options?: Partial<RootOptionsType>,
) {
  const { print, resetOnResize, rootCssClass, onload, onunload } =
    options || {};

  // The web-app requires Shadow DOM (see below). Browsers lacking it (Internet
  // Explorer) are not supported, so there the web-app silently never renders.
  if (Build.isWebApp && typeof Element.prototype.attachShadow !== 'function')
    return;

  log.verbose(`Initializing new window:`, descriptor);

  // On web clients, IPC is not available until the socket is connected.
  window.addEventListener('error', (e) => log.error(e));
  window.addEventListener('unhandledrejection', (e) => log.error(e));
  window.IPC.on('cache-reset', () => {
    Cache.clear();
    log.verbose(`CLEARED ALL CACHES`);
    Cache.write(
      `${descriptor?.type || 'unknown'}:${descriptor?.id || 'unknown'}`,
      'windowID',
    );
  });
  window.IPC.on('dynamic-stylesheet-reset', () => {
    const st = Build.isElectronApp
      ? ((G as GType).Data.read('stylesheetData') as StyleType)
      : undefined;
    dynamicStyleSheet?.update(st);
  });

  descriptor = windowArguments();
  Cache.write(`${descriptor.type}:${descriptor.id}`, 'windowID');

  // The web-app is rendered into a shadow root attached to the page's #root
  // element, so that the host page's CSS cannot restyle the web-app, and the
  // web-app's CSS cannot restyle the host page. The shadow root gets its own
  // #root, which carries the window's classes. Electron windows own their
  // document, so they render directly into #root.
  // NOTE: BlueprintJS portals (Popover, Overlay, Toaster etc.) are given #root
  // as their container (see getPortalContainer), since document.body is
  // outside the shadow root, where they would be unstyled.
  let rootElement = document.getElementById('root');
  if (Build.isWebApp && rootElement) {
    const shadowRoot = rootElement.attachShadow({ mode: 'open' });
    rootElement = document.createElement('div');
    rootElement.id = 'root';
    shadowRoot.appendChild(rootElement);
    setRootNode(shadowRoot);
  } else setRootNode(document);

  dynamicStyleSheet = new DynamicStyleSheet(getRootNode());
  const st = Build.isElectronApp
    ? ((G as GType).Data.read('stylesheetData') as StyleType)
    : undefined;
  dynamicStyleSheet.update(st);

  const skin = G.Prefs.getCharPref('global.skin') as typeof S.prefs.global.skin;
  setGlobalSkin(skin, !!print);

  // Set window type and language classes on the root html element.
  const classes: string[] = rootCssClass ? [rootCssClass] : [];
  if (Build.isElectronApp) classes.push('isElectron');
  if (Build.isWebApp) classes.push('isWebApp');
  const classArgs = [
    'className',
    'type',
    'fitToContent',
    'notResizable',
  ] as const;
  classArgs.forEach((p: keyof WindowDescriptorPrefType) => {
    const s = descriptor && p in descriptor ? descriptor[p] : undefined;
    if (s !== undefined && typeof s === 'boolean' && s) classes.push(p);
    else if (s !== undefined && typeof s === 'string') classes.push(s);
  });
  classes.push('cs-locale');
  classes.push(G.i18n.language);
  if (skin === 'dark' && !print) classes.push('bp6-dark');
  // Adding is-vagrant class only works for same origin iframe.
  if (frameElement) {
    const parentHTML =
      frameElement.ownerDocument?.getElementsByTagName('html')[0];
    if (parentHTML)
      classes.push(
        ...Array.from(parentHTML.classList).filter((c) =>
          ['is-vagrant'].includes(c),
        ),
      );
  }
  // These classes and the text direction are applied to #root rather than to
  // <html> because the web-app's #root is in a shadow root, where selectors
  // cannot reach <html>.
  if (rootElement) {
    rootElement.className = classes.join(' ');
    rootElement.dir = G.i18n.t('locale_direction');
    const html = document.querySelector('html');
    if (html && html.classList.contains('ownsDocument'))
      rootElement.classList.add('ownsDocument');
  }

  ignoreMouseRightClick(rootElement as HTMLElement);
  const root = createRoot(rootElement as HTMLElement);

  root.render(
    <StrictMode>
      <Controller print={print ?? null} resetOnResize={resetOnResize ?? true}>
        {component}
      </Controller>
    </StrictMode>,
  );

  window.onbeforeunload = () => {
    if (typeof onunload === 'function') onunload();
    // A web-app page may be restored from the browser's back-forward cache
    // (or stay open if another beforeunload listener cancels leaving), and it
    // cannot render without its preloaded Cache. The Cache is only in memory,
    // so it is discarded with the page anyway.
    if (!Build.isWebApp) Cache.clear();
  };

  if (typeof onload === 'function') onload();
}
