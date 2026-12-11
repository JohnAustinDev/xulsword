import type React from 'react';
import { getSwordOptions, ofClass } from '../../../common.ts';
import { sanitizeHTML } from '../../../sanitizeHTML.ts';
import C from '../../../constant.ts';
import { GI } from '../../G.ts';
import {
  blockTouchEvents,
  doUntilDone,
  eventHandled,
  isBlockedEvent,
  unBlockEvents,
} from '../../common.ts';
import log from '../../log.ts';
import { getRootNode } from '../../rootNode.ts';
import { delayHandler } from '../libxul/xul.tsx';

import type { BookGroupType } from '../../../type.ts';
import type Chooser from './chooser.tsx';

export default function handler(
  this: Chooser,
  e: React.SyntheticEvent | PointerEvent | WheelEvent,
): void {
  if (isBlockedEvent(e)) return;
  const nativeEvent = 'nativeEvent' in e ? e.nativeEvent : (e as Event);
  const ep = nativeEvent instanceof PointerEvent ? nativeEvent : null;
  const { pointerType } = ep ?? {};
  switch (e.type) {
    case 'pointerdown': {
      if (ep?.currentTarget instanceof HTMLElement) {
        ep.currentTarget.classList.remove('show');
        return; // let viewportParentH finish handling this event
      }
      break;
    }

    case 'pointerenter': {
      const oc = ofClass(
        ['headingmenu', 'bookgroup', 'bookgroupitem', 'chaptermenucell'],
        e.target,
      );
      if (!oc) return;
      const { bookGroups, headingsModule } = this.props;
      const { state } = this;
      const { element, type } = oc;
      const bookgroup = element.dataset.bookgroup as BookGroupType;
      switch (type) {
        case 'bookgroup': {
          // A group change happens only after the pointer has rested on a
          // group for bookgroupHoverDelay. Entering any group (even the
          // selected one) cancels a change still pending for another group.
          if (this.bookgroupTO) clearTimeout(this.bookgroupTO);
          this.bookgroupTO = undefined;
          if (
            bookgroup &&
            state.bookGroup !== bookgroup &&
            bookGroups?.includes(bookgroup)
          )
            delayHandler(
              this,
              () => this.setState({ bookGroup: bookgroup }),
              [],
              C.UI.Chooser.bookgroupHoverDelay,
              'bookgroupTO',
            );
          break;
        }

        case 'bookgroupitem': {
          const bookList = getRootNode().querySelector('.book-list');
          if (ep && bookList) {
            if (
              ep.clientY <
              bookList.getBoundingClientRect().top +
                C.UI.Chooser.mouseScrollMargin
            )
              this.startSlidingDown(e, 65);
            else if (
              ep.clientY >
              bookList.getBoundingClientRect().bottom -
                C.UI.Chooser.mouseScrollMargin
            )
              this.startSlidingUp(e, 65);
            else this.stopSliding();
          }
          break;
        }

        case 'headingmenu':
        case 'chaptermenucell': {
          const oc3 = ofClass('chaptermenu', e.target);
          if (!oc3) return;
          const { element: chaptermenu } = oc3;
          const { target } = e;
          const { book, chapter } =
            target instanceof HTMLElement ? target.dataset : {};
          if (!book || !chapter || !headingsModule) return;
          const { viewportParentHandler } = this.props;
          const headingmenu = chaptermenu.getElementsByClassName(
            'headingmenu',
          )[0] as HTMLElement;
          while (headingmenu.firstChild) {
            headingmenu.removeChild(headingmenu.firstChild);
          }
          // Set LibSword options and read the chapter
          const options = getSwordOptions(false, C.BIBLE);
          options.Headings = 'On';
          options['Verse Numbers'] = 'On';
          // Regex gets array of headings and their following verse tags
          const hdplus =
            /<h\d[^>]*class="head1[^"]*"[^>]*>.*?<\/h\d>.*?<sup[^>]*>\d+<\/sup>/gim;
          // Regex parses heading from array member strings
          const hd = /<h\d([^>]*class="head1[^"]*"[^>]*>)(.*?)<\/h\d>/i;
          // Rexgex parses verse number from array member strings
          const vs = /<sup[^>]*>(\d+)<\/sup>/i; // Get verse from above
          doUntilDone((renderPromise) => {
            const result = GI.LibSword.getChapterText(
              { text: '', notes: '' },
              renderPromise,
              headingsModule,
              `${book}.${chapter}`,
              options,
            );
            if (!renderPromise?.waiting()) {
              const { text } = result;
              const headings = text.match(hdplus);
              if (headings) {
                let hr = false;
                for (let x = 0; x < headings.length; x += 1) {
                  const h = headings[x];
                  if (h) {
                    const mh = h.match(hd);
                    const mv = h.match(vs);
                    if (mh && mv) {
                      const [, tag, txt] = mh;
                      const [, verse] = mv;
                      const text = txt.replace(/<[^>]*>/g, '');
                      if (tag && text && !/^\s*$/.test(text)) {
                        if (hr)
                          headingmenu.appendChild(document.createElement('hr'));
                        const a = headingmenu.appendChild(
                          document.createElement('a'),
                        );
                        sanitizeHTML(a, text);
                        a.className = `heading-link cs-${headingsModule}`;
                        a.dataset.module = headingsModule;
                        a.dataset.book = book;
                        a.dataset.chapter = chapter;
                        a.dataset.verse = verse;
                        hr = true;
                      }
                    }
                  }
                }
              }
              // If headings were found, then display them inside the popup
              if (headingmenu.childNodes.length) {
                const row = chaptermenu.firstChild as HTMLElement;
                if (row) {
                  headingmenu.style.top = `${Number(
                    -2 +
                      (1 + Math.floor((Number(chapter) - 1) / 10)) *
                        row.offsetHeight,
                  )}px`;
                  chaptermenu.classList.add('show');
                }
              } else if (pointerType !== 'mouse') {
                // Touch followon events were blocked (below) and no menu items
                // exist, so unblock and handle with viewportParentHandler.
                unBlockEvents();
                return viewportParentHandler(e);
              }
            }
          });
          // Touch followon events were blocked (below) but headingmenu
          // pointerdown should be handled, so unblock now for that.
          if (type === 'headingmenu') {
            unBlockEvents();
            return;
          }
          break;
        }
        default:
          if (Build.isDevelopment)
            log.warn(`Unhandled chooserH mouseover on: '${type}'`);
          return;
      }
      // We've handled pointerover, so ignore followon events, until
      // the user points again another time.
      blockTouchEvents(C.UI.Chooser.bookgroupHoverDelay, pointerType);
      break;
    }

    case 'pointerleave': {
      if (ep) {
        if (this.headingmenuTO) clearTimeout(this.headingmenuTO);
        // Moving across a book group without resting there should not change
        // the group. Touch has no hover, and its pointerleave follows the
        // tap, so a touch must not cancel the change it started.
        if (
          pointerType !== 'touch' &&
          ofClass(['bookgroup'], e.currentTarget) &&
          this.bookgroupTO
        ) {
          clearTimeout(this.bookgroupTO);
          this.bookgroupTO = undefined;
        }
        const ch3 = ofClass(['chaptermenu'], ep.target);
        const { relatedTarget } = ep;
        if (ch3 && relatedTarget instanceof HTMLElement) {
          const { element: chaptermenu } = ch3;
          if (!relatedTarget.classList.contains('headingmenu')) {
            chaptermenu.classList.remove('show');
          }
        }
      }
      break;
    }

    case 'wheel': {
      const ew = nativeEvent as WheelEvent;
      const { rowHeight, listAreaHeight } = this;
      if (!rowHeight) return;
      // Slide by a distance proportional to the wheel distance. The delta may
      // be reported in pixels, lines or pages, so normalize it to pixels first.
      let px = ew.deltaY;
      if (ew.deltaMode === WheelEvent.DOM_DELTA_LINE) px *= rowHeight;
      else if (ew.deltaMode === WheelEvent.DOM_DELTA_PAGE) px *= listAreaHeight;
      // Rows may be fractional, which keeps small (trackpad) deltas from
      // rounding away to no movement at all.
      const rows = px / (2 * rowHeight);
      // A wheel event takes over from any hover-initiated sliding.
      this.stopSliding();
      let slid = false;
      if (rows < 0) slid = this.slideDown(-1 * rows);
      else if (rows > 0) slid = this.slideUp(rows);
      // When the slider is already at the end it is moving toward, return
      // without handling the event.
      if (!slid) return;
      break;
    }

    default:
      if (Build.isDevelopment)
        log.warn(`Unhandled ChooserH event type: '${e.type}'`);
      return;
  }

  eventHandled(e);
}
