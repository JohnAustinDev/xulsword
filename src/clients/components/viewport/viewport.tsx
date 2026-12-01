import React from 'react';
import ReactDOM from 'react-dom';
import { Intent, Tag } from '@blueprintjs/core';
import Subscription from '../../../subscription.ts';
import VerseKey from '../../../verseKey.ts';
import { playAudio } from '../../../commands.ts';
import C from '../../../constant.ts';
import { getPanelWidths, ofClass, stringHash } from '../../../common.ts';
import Popup from '../popup/popup.tsx';
import * as H from '../popup/popupParentH.ts';
import { G, GI } from '../../G.ts';
import RenderPromise from '../../renderPromise.ts';
import { getRootElement, getRootNode, getShadowHost } from '../../rootNode.ts';
import log from '../../log.ts';
import { canPin } from '../../chapterScopes.ts';
import {
  audioConfigs,
  audioSelections,
  chooserGenbks,
  clearPending,
  remoteAudioConfigs,
  remoteAudioSelections,
} from '../../common.ts';
import { addClass, topHandle } from '../libxul/xul.tsx';
import { Hbox, Vbox } from '../libxul/boxes.tsx';
import Dialog from '../libxul/dialog.tsx';
import Spacer from '../libxul/spacer.tsx';
import Button from '../libxul/button.tsx';
import Chooser from '../chooser/chooser.tsx';
import GenbookChooser from '../genbookChooser/genbookChooser.tsx';
import Tabs from '../tabs/tabs.tsx';
import Atext, { forgetMinimizedDicts } from '../atext/atext.tsx';
import './viewport.css';

import type { SyntheticEvent } from 'react';
import type {
  AudioPlayerFileGB,
  LocationVKType,
  AudioPlayerFileVK,
  GType,
  V11nType,
} from '../../../type.ts';
import type S from '../../../defaultPrefs.ts';
import type { RenderPromiseState } from '../../renderPromise.ts';
import type { XulProps } from '../libxul/xul.tsx';
import type {
  PopupParent,
  PopupParentState,
  ViewportPopupProps,
} from '../popup/popupParentH.ts';
import type { XulswordState } from '../xulsword/xulsword.tsx';

type ViewportProps = ViewportPopupProps &
  XulProps & {
    location: typeof S.prefs.xulsword.location;
    selection: typeof S.prefs.xulsword.selection;
    scroll: typeof S.prefs.xulsword.scroll;
    audio: typeof S.prefs.xulsword.audio;
    keys: typeof S.prefs.xulsword.keys;
    focusPanel: number;
    showChooser: typeof S.prefs.xulsword.showChooser;
    showControls?: typeof S.prefs.xulsword.showControls;
    tabs: typeof S.prefs.xulsword.tabs;
    panels: typeof S.prefs.xulsword.panels;
    ilModules: typeof S.prefs.xulsword.ilModules;
    mtModules: typeof S.prefs.xulsword.mtModules;
    noteBoxHeight: typeof S.prefs.xulsword.noteBoxHeight;
    minimizeNoteBox: typeof S.prefs.xulsword.minimizeNoteBox;
    ownWindow: boolean;

    eHandler: (e: React.SyntheticEvent) => void;
    bbDragEnd: (e: PointerEvent, value: any) => void;
    xulswordHandler?: (e: React.SyntheticEvent | PointerEvent) => void;
    xulswordState: React.Component<any, XulswordState>['setState'];
  };

type ViewportState = PopupParentState &
  RenderPromiseState & {
    reset: number;
  };

// Download and install an audio file that is not installed but is offered by
// a remote repository, then play it (Electron app only).
async function installAndPlayAudio(
  file: AudioPlayerFileVK | AudioPlayerFileGB,
) {
  const result = await (G as GType).Module.installRemoteAudio(file);
  if (result === true) await playAudio(file);
  else {
    // Don't use Shell.beep(): it crashes Electron on Linux.
    log.error(`Could not install audio: ${result}`);
    const close = () =>
      Subscription.publish.setControllerState({ dialogs: [] }, false);
    Subscription.publish.setControllerState(
      {
        dialogs: [
          <Dialog
            key="installAudioError"
            className="modulesInstalled"
            body={
              <Tag icon="error" intent={Intent.DANGER} multiline>
                {result}
              </Tag>
            }
            buttons={
              <>
                <Spacer flex="10" />
                <Button flex="1" fill="x" onPointerDown={close}>
                  {(G as GType).i18n.t('ok.label')}
                </Button>
              </>
            }
          />,
        ],
      },
      false,
    );
  }
}

export default class Viewport
  extends React.Component<ViewportProps, ViewportState>
  implements PopupParent
{
  popupParentHandler: typeof H.popupParentHandler;

  popupHandler: typeof H.popupHandler;

  popupClickClose: typeof H.popupClickClose;

  popupDelayTO: PopupParent['popupDelayTO'];

  popupUnblockTO: PopupParent['popupUnblockTO'];

  renderPromise: RenderPromise;

  loadingRef: React.RefObject<HTMLDivElement | null>;

  popupRef: React.RefObject<Popup | null>;

  tabrowObserver: MutationObserver;

  shadowHostObserver: MutationObserver;

  shadowHostResizeEnd: (() => void) | null;

  shadowHostResizeTO: ReturnType<typeof setTimeout> | undefined;

  constructor(props: ViewportProps) {
    super(props);

    this.state = {
      ...H.PopupParentInitState,
      reset: 0,
      renderPromiseID: 0,
    };

    this.popupParentHandler = H.popupParentHandler.bind(this);
    this.popupHandler = H.popupHandler.bind(this);
    this.audioHandler = this.audioHandler.bind(this);
    this.popupClickClose = H.popupClickClose.bind(this);

    this.loadingRef = React.createRef();
    this.popupRef = React.createRef();
    this.renderPromise = new RenderPromise(this, this.loadingRef);
    this.tabrowObserver = new MutationObserver(() => this.syncTabrow());
    this.shadowHostObserver = new MutationObserver(() =>
      this.waitShadowHostResizeEnd(),
    );
    this.shadowHostResizeEnd = null;
    this.shadowHostResizeTO = undefined;
  }

  componentDidMount() {
    // Tabs components change their tabs after their own state updates (and
    // even hide tabs imperatively) which do not update Viewport.
    const tabrow = this.loadingRef.current?.querySelector('.tabrow');
    if (Build.isWebApp && tabrow) {
      this.tabrowObserver.observe(tabrow, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style'],
      });
    }
    const host = getShadowHost();
    if (host instanceof HTMLElement) {
      this.shadowHostObserver.observe(host, {
        attributes: true,
        attributeFilter: ['style'],
      });
      this.syncShadowHostHeight();
    }
    this.syncClasses();
    forgetMinimizedDicts(this.props.panels);
  }

  componentDidUpdate() {
    const { props, state, renderPromise } = this;
    const { popupParent, elemdata } = state;
    if (popupParent && !getRootNode().contains(popupParent)) {
      this.setState({ popupParent: null });
    } else if (popupParent && elemdata?.length) {
      // Do the fade in effect
      popupParent.getElementsByClassName('npopup')[0]?.classList.remove('hide');
    }
    this.syncClasses();
    forgetMinimizedDicts(props.panels);
    renderPromise.dispatch();
  }

  componentWillUnmount() {
    clearPending(this, ['popupDelayTO', 'popupUnblockTO']);
    this.tabrowObserver.disconnect();
    this.shadowHostObserver.disconnect();
    this.removeShadowHostResizeEnd();
    getRootElement()?.classList.remove('multi-panel');
    getShadowHost()?.classList.remove('multi-panel');
  }

  // Mirrors DOM state that CSS would otherwise need :has() to react to:
  // - #root.multi-panel follows the .textarea element's own multi/single
  //   panel class (computed in render()). The Web App's shadow host follows
  //   it too, so host page CSS can style it.
  // - .viewport.has-audio follows whether any .audio-icon was rendered
  //   anywhere in the viewport (panels or the chooser).
  // - .tabrow.no-visible-tabs and .viewport.no-visible-tabs (see
  //   syncTabrow()).
  syncClasses() {
    const viewportEl = this.loadingRef.current;
    if (!viewportEl) return;
    const isMultiPanel = !!viewportEl.querySelector('.textarea.multi-panel');
    getRootElement()?.classList.toggle('multi-panel', isMultiPanel);
    getShadowHost()?.classList.toggle('multi-panel', isMultiPanel);
    viewportEl.classList.toggle(
      'has-audio',
      !!viewportEl.querySelector('.audio-icon'),
    );
    this.syncTabrow();
  }

  // Web App only: when the user resizes the shadow host (the host page may
  // give it CSS resize), the browser sets an explicit height on it. That
  // height is moved to the host's --min-height variable (see head.css), but
  // never below the host's --min-height-floor.
  syncShadowHostHeight() {
    const host = getShadowHost();
    if (!(host instanceof HTMLElement)) return;
    const { style } = host;
    if (!style.height) return;
    const resizedHeight = host.getBoundingClientRect().height;
    style.removeProperty('height');
    const delta = resizedHeight - host.getBoundingClientRect().height;
    // Resolve the variables (which may be CSS expressions) to px. An unset
    // variable resolves to 0.
    const probe = document.createElement('div');
    getRootNode().appendChild(probe);
    const resolve = (variable: string) => {
      probe.style.cssText = `position: absolute; visibility: hidden; height: var(${variable});`;
      return probe.getBoundingClientRect().height;
    };
    const minHeight = resolve('--min-height');
    const floor = resolve('--min-height-floor');
    probe.remove();
    style.setProperty(
      '--min-height',
      `${Math.max(floor, minHeight + delta)}px`,
    );
  }

  // While the user drags the resize handle, the browser keeps changing the
  // host's explicit height, so syncShadowHostHeight() waits until the drag
  // ends rather than relaying out the Web App at every pointer move. A mouse
  // drag ends with pointerup, but a touch drag of the resize handle (Chrome
  // Android) sends the page no pointer, touch or mouse events at all. So the
  // drag is also taken to have ended once the height stops changing.
  waitShadowHostResizeEnd() {
    const host = getShadowHost();
    if (!(host instanceof HTMLElement) || !host.style.height) return;
    clearPending(this, 'shadowHostResizeTO');
    this.shadowHostResizeTO = setTimeout(
      () => this.shadowHostResizeEnd?.(),
      C.UI.WebApp.resizeEndDelay,
    );
    if (this.shadowHostResizeEnd) return;
    const resizeEnd = () => {
      this.removeShadowHostResizeEnd();
      this.syncShadowHostHeight();
    };
    this.shadowHostResizeEnd = resizeEnd;
    ['pointerup', 'mouseup'].forEach((type) =>
      window.addEventListener(type, resizeEnd, true),
    );
  }

  removeShadowHostResizeEnd() {
    clearPending(this, 'shadowHostResizeTO');
    const { shadowHostResizeEnd } = this;
    if (!shadowHostResizeEnd) return;
    ['pointerup', 'mouseup'].forEach((type) =>
      window.removeEventListener(type, shadowHostResizeEnd, true),
    );
    this.shadowHostResizeEnd = null;
  }

  // Web App only: hide the tabrow when none of its tabs are visible. Tabs may
  // be hidden by CSS (including third-party CSS) so the computed display of
  // each tab and its ancestors, up to the tabrow, is checked. The class is
  // also set on the viewport so the chooser, which precedes the textarea,
  // can stay aligned with the textrow.
  syncTabrow() {
    if (!Build.isWebApp) return;
    const viewportEl = this.loadingRef.current;
    const tabrow = viewportEl?.querySelector('.tabrow');
    if (!viewportEl || !tabrow) return;
    const isDisplayed = (el: Element | null): boolean =>
      !el ||
      el === tabrow ||
      (getComputedStyle(el).display !== 'none' &&
        isDisplayed(el.parentElement));
    const hasVisibleTab = Array.from(
      tabrow.querySelectorAll('.tabs > .tab'),
    ).some((tab) => isDisplayed(tab));
    tabrow.classList.toggle('no-visible-tabs', !hasVisibleTab);
    viewportEl.classList.toggle('no-visible-tabs', !hasVisibleTab);
  }

  audioHandler(
    selection: AudioPlayerFileVK | AudioPlayerFileGB | null,
    e: React.SyntheticEvent,
  ) {
    const { audio } = this.props;
    const atextClick = !!ofClass(['textarea'], e.target)?.element;
    let file: AudioPlayerFileVK | AudioPlayerFileGB | null | undefined;
    if (selection && (!atextClick || !audio.open)) file = selection;
    if (!selection || (atextClick && audio.open)) file = null;
    if (typeof file !== 'undefined') {
      // The actual audio file may be changed during viewportParent rendering,
      // because at that time all available audio file options are again
      // collected and a single option will be selected according to current
      // defaults.
      if (
        file &&
        Build.isElectronApp &&
        !audioSelections(file).length &&
        remoteAudioSelections(file).length
      ) {
        void installAndPlayAudio(file);
      } else void playAudio(file);
    }
  }

  render() {
    const {
      props,
      state,
      renderPromise,
      loadingRef,
      popupRef,
      popupParentHandler,
      popupClickClose,
      popupHandler,
      audioHandler,
    } = this;
    const {
      location,
      selection,
      keys,
      focusPanel,
      audio,
      show,
      place,
      tabs,
      panels,
      ilModules: ilModules0,
      mtModules,
      scroll,
      isPinned: isPinned0,
      noteBoxHeight,
      minimizeNoteBox,
      showChooser,
      showControls,
      ownWindow,
      eHandler,
      bbDragEnd,
      xulswordHandler,
      xulswordState,
      atextRefs,
    } = props;
    const { reset, elemdata, gap, popupParent, popupReset } = state;

    const tabcntl = G.Prefs.getBoolPref('xulsword.tabcntl');

    const Book = G.getBook(G.i18n.language);

    // Only panels that follow the location can be pinned
    const isPinned = panels.map((m, i) => isPinned0[i] && canPin(m));

    const firstUnpinnedBible = panels.find((m, i) => {
      return m && !isPinned[i] && G.Tab[m].type === C.BIBLE;
    });

    // Get all available books from unpinned versekey modules
    const availableBooks: Set<string> = new Set();
    panels.forEach((m, i) => {
      if (m && !isPinned[i] && G.Tab[m].isVerseKey) {
        GI.getBooksInVKModule(
          G.getBooks(G.i18n.language).map((b) => b.code),
          renderPromise,
          m,
        ).forEach((bk) => availableBooks.add(bk));
      }
    });

    // Get each panel's interlinear module options according to testament
    const ilModuleOptions = panels.map(() => ['']);
    const panelHasILOptions = panels.map(() => false);
    panels.forEach((_panel: string | null, i: number) => {
      const tabbank = tabs[i];
      const panelHasBible =
        tabbank &&
        tabbank.some((t) => {
          return G.Tab[t].type === C.BIBLE;
        });
      if (panelHasBible && location?.book) {
        panelHasILOptions[i] = Boolean(
          G.FeatureModules.hebrew[0] || G.FeatureModules.greek[0],
        );
        const bk = location.book in Book ? Book[location.book] : null;
        if (bk) {
          const ml = G.FeatureModules.hebrew
            .concat(G.FeatureModules.greek)
            .filter((m) =>
              GI.getBooksInVKModule([], renderPromise, m).includes(bk.code),
            );
          if (ml.length) ilModuleOptions[i] = ml;
        }
      }
    });

    // Hide, disable or enable each panel's interlinear (ORIG) tab:
    // The interlinear tab is hidden if the panel has no ilModuleOption
    //   (see logic above). Otherwise:
    // It is visible and disabled if selected module/bookGroup does
    //   not support ilModuleOption.
    // It is visible and active if ilModule is set (to any module). The active
    //   module is then:
    //   - ilModule itself, if it is an ilModuleOption, or else
    //   - the user's last chosen module for the testament (global.interlinear
    //     pref), if it is an ilModuleOption, or else
    //   - the first (default) ilModuleOption.
    // It is visible but inactive otherwise.
    const interlinear = G.Prefs.getComplexValue('global.interlinear') as
      typeof S.prefs.global.interlinear | undefined;
    const bookGroup =
      location?.book && location.book in Book
        ? Book[location.book].bookGroup
        : null;
    const ilChosen =
      bookGroup === 'ot' || bookGroup === 'nt'
        ? interlinear?.[bookGroup]
        : undefined;
    const ilModules = ilModules0.slice();
    panels.forEach((panel, i) => {
      const options = ilModuleOptions[i];
      const ilpref = ilModules0[i] === 'disabled' ? null : ilModules0[i];
      if (panelHasILOptions[i] && panel && G.Tab[panel].type !== C.BIBLE) {
        ilModules[i] = 'disabled'; // visible and disabled
      } else if (ilpref && options[0]) {
        // visible and active
        if (options.includes(ilpref)) {
          ilModules[i] = ilpref;
        } else if (ilChosen && options.includes(ilChosen)) {
          ilModules[i] = ilChosen;
        } else [ilModules[i]] = options;
      } else {
        ilModules[i] = ''; // visible and inactive (or hidden if no options)
      }
    });

    const panelWidths = getPanelWidths({ panels, ilModules, isPinned });

    // The tabs and panels props are used to determine how many banks of tabs
    // will be shown, which tabs are in each bank and how wide the bank is,
    // as well as how many panels will be shown and how wide the panel is.
    // - tabs: (string[] | null)[]
    // Where string[] is a tab bank, and null tab banks are not drawn.
    // - panels: (string | null)[]
    // Where string is a panel's selected module, and null panels are not drawn.
    // These two props work together as follows:
    // - The length of the panels array determines the possible number of panels.
    // - Panels which are null or undefined will not be rendered, and neither will
    //   the tab bank sharing the same index (whether the tab bank is null or not).
    // - A panel with a null tab bank will not be shown IF a previous panel has
    //   width, because the previous panel's width will be increased by an
    //   additional column. The previous panel's tab bank width will also grow
    //   accordingly.
    const tabWidths: Array<number | null> = panels.map((panel, i) => {
      let r: number | null = tabs[i] ? 1 : 0;
      if (!panel && panel !== '') r = null;
      return r;
    });
    if (tabs.length) {
      for (let i = panels.length - 1; i >= 0; i -= 1) {
        if ((panels[i] || panels[i] === '') && !tabs[i] && i > 0) {
          let ut = i - 1;
          let numPanels = 1;
          while (ut > -1 && (!panelWidths[ut] || !tabWidths[ut])) {
            if (panelWidths[ut] !== null) {
              numPanels += 1;
              tabWidths[ut] = 0;
              panelWidths[ut] = 0;
            }
            ut -= 1;
          }
          if (ut > -1) {
            panelWidths[i] = 0;
            tabWidths[ut] = 1 + numPanels;
            panelWidths[ut] = 1 + numPanels;
          }
          i = ut;
        }
      }
    }

    // Some wide panels will be rendered in multiple columns, making them
    // easier to read. Dictionary modules do not support multi-columm layout,
    // and interlinear display is better without it.
    const columns = panelWidths.map((c, i) => {
      const panel = panels[i];
      const type = panel ? G.Tab[panel].type : null;
      const ilActive =
        !!ilModuleOptions[i][0] &&
        !!ilModules[i] &&
        ilModules[i] !== 'disabled';
      return ilActive || type === C.DICTIONARY ? 1 : c;
    });

    // Each text's book/chapter/verse must be according to location v11n.
    const locs: LocationVKType[] = [];
    if (location) {
      const { book, chapter, verse: vs, v11n } = location;
      panels.forEach((panel) => {
        const tov11n = panel && G.Tab[panel].v11n;
        // Verse is inconsequential when scroll is null, so then keep
        // verse at 1 to prevent unnecessary Atext render cycles.
        const verse = (scroll && vs) || 1;
        locs.push(
          new VerseKey({ book, chapter, verse, v11n }, renderPromise).location(
            tov11n || undefined,
          ),
        );
      });
    }

    const numPanels = panels.filter((m) => m || m === '').length;

    const visiblePanels = panels.filter(
      (m, i) => m && panelWidths[i] && columns[i],
    );

    // A pinned general book cannot be controlled by the chooser.
    const chooser = chooserGenbks(panels, isPinned).some((group) =>
      group.some((i) => panelWidths[i] && columns[i]),
    )
      ? 'genbook'
      : 'bible';

    // The chooser leaves room for audio icons if any visible Bible has audio,
    // so its width does not change when panels are pinned or unpinned.
    const chooserAudioSpace = visiblePanels.some(
      (m) =>
        m &&
        G.Tab[m].type === C.BIBLE &&
        (audioConfigs(m, renderPromise).length || remoteAudioConfigs(m).length),
    );

    // Web-app always shows the chooser unless width <= mobileW in which case
    // it is never shown: the showChooser prop adds a CSS class by which it is
    // hidden. Also Electron xulswordWin showing genbk must always show the
    // chooser or else it cannot be controlled in any way.
    const showingChooser = Build.isWebApp
      ? window.innerWidth > C.UI.WebApp.mobileW
      : showChooser ||
        (ownWindow && Build.isElectronApp && chooser === 'genbook');

    const chooserV11n =
      panels.reduce(
        (p, c) => p || (c && c in G.Tab && G.Tab[c].v11n) || null,
        null,
      ) || 'KJV';

    const bookGroups = C.SupportedBookGroups.filter(
      (bg) =>
        ['ot', 'nt'].includes(bg) ||
        panels.some(
          (p) =>
            p &&
            GI.getBooksInVKModule([], renderPromise, p).some(
              (bk) => Book[bk].bookGroup === bg,
            ),
        ),
    );

    const style = Build.isElectronApp
      ? {
          style: {
            minWidth: `${(showingChooser ? 300 : 0) + C.UI.Viewport.minPanelWidth * numPanels}px`,
          },
        }
      : {};

    let cls = '';
    if (ownWindow) cls += ' ownWindow';

    const tabBankElements = panels.map((_p: string | null, i: number) => {
      const tabWidth = tabWidths[i];
      if (tabWidth) {
        const width = `${100 * (tabWidth / numPanels)}%`;
        const tabsi = tabs[i];
        // Tabs key does not need to change after external resizing (because
        // that is handled by a resizeObserver). However, anything that changes
        // the number or width of tabs must be in this key, so that Tabs will be
        // redrawn correctly.
        const key = stringHash([
          i,
          isPinned,
          tabcntl,
          tabsi?.join(),
          mtModules[i],
          ilModules[i],
          ilModuleOptions[i],
        ]);
        if (!tabsi) return <Hbox key={key} style={{ width }} />;
        return (
          <Tabs
            key={key}
            style={{ width }}
            panelIndex={i}
            isPinned={isPinned[i]}
            module={panels[i]}
            tabs={tabsi}
            tabcntl={tabcntl}
            ilModule={ilModules[i]}
            ilModuleOption={ilModuleOptions[i]}
            mtModule={mtModules[i]}
            xulswordState={xulswordState}
          />
        );
      }
      return null;
    });

    // The panel (if any) whose notebox the open popup is nested in. Its atext
    // is marked during render, so that the class is there before the popup
    // mounts and positions itself.
    const nbPopupPanel = popupParent?.closest('.nb')
      ? Number(popupParent.closest<HTMLElement>('.atext')?.dataset.index ?? -1)
      : -1;

    const panelElements = panels.map((panel: string | null, i: number) => {
      const panelWidth = panelWidths[i];
      const column = columns[i];
      if (panelWidth && column && (panel || panel === '')) {
        return (
          <Atext
            key={[i, reset].join('.')}
            className={i === nbPopupPanel ? 'nb-popup-open' : undefined}
            style={{
              flexGrow: `${panelWidths[i]}`,
              flexShrink: `${numPanels - panelWidth}`,
            }}
            panelIndex={i}
            location={locs[i]}
            selection={selection}
            module={panels[i]}
            modkey={keys[i]}
            ilModule={ilModules[i]}
            ilModuleOption={ilModuleOptions[i]}
            columns={column}
            audio={audio}
            show={show}
            place={place}
            scroll={scroll}
            isPinned={isPinned[i]}
            noteBoxHeight={noteBoxHeight[i]}
            minimizeNoteBox={minimizeNoteBox?.[i]}
            showChooser={Build.isWebApp ? showChooser : undefined}
            showControls={showControls}
            ownWindow={ownWindow}
            onAudioClick={audioHandler}
            bbDragEnd={bbDragEnd}
            popupParentHandler={popupParentHandler}
            xulswordHandler={xulswordHandler}
            xulswordState={xulswordState}
            onWheel={(e: SyntheticEvent) => {
              eHandler(e);
              this.popupParentHandler(e, panel);
            }}
            onPointerEnter={(e: SyntheticEvent) => {
              this.popupParentHandler(e, panel);
            }}
            onPointerDown={(e: SyntheticEvent) => {
              this.popupParentHandler(e, panel);
            }}
            onPointerMove={(e: SyntheticEvent) => {
              this.popupParentHandler(e, panel);
            }}
            onPointerLeave={(e: SyntheticEvent) => {
              this.popupParentHandler(e, panel);
            }}
            ref={atextRefs[i]}
          />
        );
      }
      return null;
    });

    log.silly('viewport state: ', state);

    return (
      <Hbox
        domref={loadingRef}
        {...addClass(`viewport ${cls} bp6-focus-disabled`, props)}
        {...style}
        {...topHandle('onPointerDown', (e) => {
          eHandler(e);
          popupClickClose(e as React.PointerEvent);
        })}
        {...topHandle('onPointerMove', popupParentHandler)}
      >
        {chooser === 'bible' && showingChooser && (
          <Chooser
            className={`chooser-animation${showChooser ? '' : ' hide'}`}
            key={[reset, location?.book].join('.')}
            selection={location?.book || ''}
            v11n={chooserV11n as V11nType}
            headingsModule={firstUnpinnedBible}
            audioSpace={chooserAudioSpace}
            bookGroups={bookGroups}
            availableBooks={availableBooks}
            viewportParentHandler={eHandler}
            onAudioClick={audioHandler}
          />
        )}
        {chooser === 'genbook' && showingChooser && (
          <GenbookChooser
            className={`chooser-animation${showChooser ? '' : ' hide'}`}
            key={reset}
            panels={panels}
            isPinned={isPinned}
            keys={keys}
            focusPanel={focusPanel}
            xulswordState={xulswordState}
            onAudioClick={audioHandler}
          />
        )}

        <Vbox
          className={[
            'textarea',
            tabBankElements.filter(Boolean).length > 1
              ? 'multi-panel'
              : 'single-panel',
          ].join(' ')}
          flex="1"
          onKeyDown={eHandler}
          onBlur={eHandler}
        >
          <div className="tabrow">{tabBankElements}</div>

          <Hbox
            className={`textrow userFontBase${
              panelElements.filter(Boolean).length === 1 ? ' single-atext' : ''
            }`}
            flex="1"
          >
            {popupParent &&
              elemdata?.length &&
              ReactDOM.createPortal(
                <Popup
                  className="hide"
                  key={[gap, elemdata.length, popupReset].join('.')}
                  elemdata={elemdata}
                  gap={gap}
                  onPointerMove={popupHandler}
                  onPopupClick={popupHandler}
                  onSelectChange={popupHandler}
                  onMouseLeftPopup={popupHandler}
                  onPopupContextMenu={popupHandler}
                  ref={popupRef}
                />,
                popupParent,
              )}

            {panelElements}
          </Hbox>
        </Vbox>
      </Hbox>
    );
  }
}
