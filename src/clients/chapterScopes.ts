// Any general book whose config file has a ChapterScopes entry tracks together
// with the xulsword location, and so also with Bibles, commentaries and other
// such general books: selecting a chapter which has a scope changes the
// location to that scope, and a change of location selects the chapter whose
// scope contains the new location. Pinned panels do not track.

import Cache from '../cache.ts';
import { diff, gbAudioPaths } from '../common.ts';
import VerseKey from '../verseKey.ts';
import { G, GI } from './G.ts';
import { doUntilDone } from './common.ts';
import log from './log.ts';

import type React from 'react';
import type { LocationVKType, OSISBookType, V11nType } from '../type.ts';
import type RenderPromise from './renderPromise.ts';
import type { XulswordState } from './components/xulsword/xulsword.tsx';

// A verse as [book index in v11n, chapter, verse].
type VersePosition = [number, number, number];

type ScopeRange = { first: VersePosition; last: VersePosition };

type ChapterScope = {
  key: string;
  scope: string;
  ranges: ScopeRange[]; // never empty, and the main one is first
};

type ModuleScopes = {
  v11n: V11nType;
  books: OSISBookType[];
  keys: Set<string>; // every key of the module
  chapters: ChapterScope[]; // those having a scope, in document order
};

export type ScopeTrackState = Pick<
  XulswordState,
  'panels' | 'keys' | 'isPinned' | 'location'
>;

type ScopeTrackResult = Partial<
  Pick<XulswordState, 'keys' | 'location' | 'selection' | 'scroll'>
>;

const NoScopes: ModuleScopes = {
  v11n: 'KJV',
  books: [],
  keys: new Set(),
  chapters: [],
};

function hasScopes(module: string | null | undefined): module is string {
  return !!module && module in G.Tab && G.Tab[module].hasChapterScopes;
}

// Only panels that follow the xulsword location can be pinned.
export function canPin(module: string | null | undefined): boolean {
  return (
    !!module &&
    module in G.Tab &&
    (G.Tab[module].isVerseKey || hasScopes(module))
  );
}

function comparePositions(a: VersePosition, b: VersePosition): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function overlaps(
  range: ScopeRange,
  first: VersePosition,
  last: VersePosition,
): boolean {
  return (
    comparePositions(range.first, last) <= 0 &&
    comparePositions(range.last, first) >= 0
  );
}

// Parse a space separated list of OSIS references and ranges. Invalid
// references are ignored.
export function parseScope(scope: string, books: OSISBookType[]): ScopeRange[] {
  const refRE = /^(\w+)(?:\.(\d+)(?:\.(\d+))?)?$/;
  const ranges: ScopeRange[] = [];
  scope
    .split(/\s+/)
    .filter(Boolean)
    .forEach((s) => {
      const refs = s.replace(/^\w+:/, '').split('-');
      if (refs.length > 2) return;
      const m = refs.map((ref) => ref.match(refRE));
      const [mf] = m;
      const ml = m[m.length - 1];
      if (!mf || !ml) return;
      const bf = books.indexOf(mf[1] as OSISBookType);
      const bl = books.indexOf(ml[1] as OSISBookType);
      if (bf === -1 || bl === -1) return;
      // A reference without chapter or verse includes all of them.
      const first: VersePosition = [bf, Number(mf[2] ?? 1), Number(mf[3] ?? 1)];
      const last: VersePosition = [
        bl,
        Number(ml[2] ?? Infinity),
        Number(ml[3] ?? Infinity),
      ];
      if (comparePositions(first, last) <= 0) ranges.push({ first, last });
    });
  return ranges;
}

// Return the chapter scopes of a module. If renderPromise is then waiting, the
// result is not valid.
function moduleScopes(
  module: string | null | undefined,
  renderPromise: RenderPromise,
): ModuleScopes {
  if (!hasScopes(module)) return NoScopes;
  const ckey = ['chapterScopes', module];
  if (!Cache.has(...ckey)) {
    const conf = GI.getModuleConf(null, renderPromise, module);
    const treeNodes = GI.genBookTreeNodes([], renderPromise, module);
    let v11n: V11nType = conf?.Versification || 'KJV';
    let bkchs = GI.getBkChsInV11n([], renderPromise, v11n);
    if (!bkchs) {
      v11n = 'KJV';
      bkchs = GI.getBkChsInV11n([], renderPromise, v11n);
    }
    if (!conf || !treeNodes.length || !bkchs?.length) return NoScopes;
    const books = bkchs.map((x) => x[0]);
    const { ChapterScopes } = conf;
    const chapters: ChapterScope[] = [];
    const paths = gbAudioPaths(treeNodes, true);
    Object.entries(paths).forEach(([key, path]) => {
      const p = path.join('/');
      // The introduction to a parent may be given as the parent itself.
      const scope = (
        ChapterScopes?.[p] ??
        ChapterScopes?.[p.replace(/\/0$/, '')] ??
        ''
      ).trim();
      const ranges = parseScope(scope, books);
      if (ranges.length) chapters.push({ key, scope, ranges });
    });
    Cache.write(
      { v11n, books, keys: new Set(Object.keys(paths)), chapters },
      ...ckey,
    );
  }
  return Cache.read(...ckey) as ModuleScopes;
}

// Return true if a module's chapter has a scope.
export function hasChapterScope(
  module: string | null | undefined,
  key: string | null | undefined,
  renderPromise: RenderPromise,
): boolean {
  return (
    !!key &&
    moduleScopes(module, renderPromise).chapters.some((c) => c.key === key)
  );
}

// Return true if a panel's key is not a key of its module, and trackChapterScopes
// will therefore be choosing another.
export function isKeyPending(
  module: string | null | undefined,
  key: string | null | undefined,
  renderPromise: RenderPromise,
): boolean {
  if (!hasScopes(module)) return false;
  const { keys, chapters } = moduleScopes(module, renderPromise);
  if (!keys.size) return true; // not loaded yet
  return chapters.length > 0 && !(key && keys.has(key));
}

// Return the position of a location in a module's v11n, or null if its book is
// not included.
function locationPosition(
  { v11n, books }: ModuleScopes,
  location: LocationVKType,
  renderPromise: RenderPromise,
): VersePosition | null {
  const { book, chapter, verse } = new VerseKey(
    location,
    renderPromise,
  ).location(v11n);
  const b = books.indexOf(book);
  return b === -1 ? null : [b, chapter, verse || 1];
}

// Find the chapter of a module to show for a location. The current chapter is
// kept if it includes the location, since chapter scopes may overlap. If no
// scope includes the location's verse, then null is returned. But if there is no
// current chapter, then a scope which includes any verse of the location's Bible
// chapter will do, since a panel must show something.
function findChapter(
  module: string,
  location: LocationVKType,
  currentKey: string | null,
  renderPromise: RenderPromise,
): string | null {
  const scopes = moduleScopes(module, renderPromise);
  const { chapters } = scopes;
  const pos = locationPosition(scopes, location, renderPromise);
  if (!pos) return null;
  const [b, chapter] = pos;
  const current = chapters.find((c) => c.key === currentKey);
  const find = (first: VersePosition, last: VersePosition) => {
    const inAny = (c: ChapterScope) =>
      c.ranges.some((r) => overlaps(r, first, last));
    if (current && inAny(current)) return current;
    return (
      chapters.find((c) => overlaps(c.ranges[0], first, last)) ??
      chapters.find(inAny)
    );
  };
  let found = find(pos, pos);
  if (!found && !currentKey) {
    found = find([b, chapter, 0], [b, chapter, Infinity]);
  }
  return found?.key ?? null;
}

// Convert a position to that of another module's v11n.
function convertPosition(
  position: VersePosition,
  from: ModuleScopes,
  to: ModuleScopes,
  renderPromise: RenderPromise,
): VersePosition {
  const [b, chapter, verse] = position;
  const loc = new VerseKey(
    { book: from.books[b], chapter, verse, v11n: from.v11n },
    renderPromise,
  ).location(to.v11n);
  return [to.books.indexOf(loc.book), loc.chapter, loc.verse || 1];
}

function sameRange(a: ScopeRange, b: ScopeRange): boolean {
  return a.first.join() === b.first.join() && a.last.join() === b.last.join();
}

function sameRanges(a: ScopeRange[], b: ScopeRange[]): boolean {
  return a.length === b.length && a.every((r, i) => sameRange(r, b[i]));
}

// Find the chapter of a module which corresponds to a chapter of another module.
// Translations of the same book have mostly the same scopes, so they remain at
// the same chapter even where their scopes overlap or repeat. If no chapter has
// the same scope, then the location alone may not be enough to choose between
// those which include it, so one whose main range (or else any range) is also
// a range of the other chapter is found. Otherwise null is returned. Each
// module's scopes are according to its own v11n.
function findSameChapter(
  module: string,
  fromModule: string,
  fromKey: string,
  location: LocationVKType | null,
  renderPromise: RenderPromise,
): string | null {
  if (module === fromModule) return fromKey;
  const from = moduleScopes(fromModule, renderPromise);
  const to = moduleScopes(module, renderPromise);
  const chapter = from.chapters.find((c) => c.key === fromKey);
  if (!chapter) return null;
  let { ranges } = chapter;
  if (from.v11n !== to.v11n) {
    // Whole chapters and books are not converted, except for their first verse.
    const convert = (p: VersePosition) =>
      p.includes(Infinity)
        ? ([to.books.indexOf(from.books[p[0]]), p[1], p[2]] as VersePosition)
        : convertPosition(p, from, to, renderPromise);
    ranges = ranges.map((r) => ({
      first: convert(r.first),
      last: convert(r.last),
    }));
  }

  const same = to.chapters.filter((c) => sameRanges(c.ranges, ranges));
  if (same.length) {
    const nth = from.chapters
      .filter((c) => sameRanges(c.ranges, chapter.ranges))
      .findIndex((c) => c.key === fromKey);
    return (same[nth] ?? same[0]).key;
  }

  const pos = location && locationPosition(to, location, renderPromise);
  if (!pos) return null;
  const including = to.chapters.filter((c) =>
    c.ranges.some((r) => overlaps(r, pos, pos)),
  );
  return (
    (
      including.find((c) => sameRange(c.ranges[0], ranges[0])) ??
      including.find((c) =>
        c.ranges.some((r) => ranges.some((r2) => sameRange(r, r2))),
      )
    )?.key ?? null
  );
}

// Return the first verse of a chapter's scope, using the v11n of the current
// location if there is one.
function scopeLocation(
  module: string,
  key: string,
  state: ScopeTrackState,
  renderPromise: RenderPromise,
): LocationVKType | null {
  const { panels, isPinned, location } = state;
  const { v11n, books, chapters } = moduleScopes(module, renderPromise);
  const chapter = chapters.find((c) => c.key === key);
  if (!chapter) return null;
  const [b, ch, vs] = chapter.ranges[0].first;
  const vkMod = panels.find(
    (m, i) => m && !isPinned[i] && m in G.Tab && G.Tab[m].isVerseKey,
  );
  return new VerseKey(
    { book: books[b], chapter: ch, verse: vs, v11n },
    renderPromise,
  ).location(location?.v11n || (vkMod && G.Tab[vkMod].v11n) || v11n);
}

function sameVerse(a: LocationVKType | null, b: LocationVKType | null) {
  return (
    a?.book === b?.book &&
    a?.chapter === b?.chapter &&
    (a?.verse || 1) === (b?.verse || 1) &&
    a?.v11n === b?.v11n
  );
}

// Return the changes to state that are required for general book panels and
// the location to track together, or null if there are none. The prev state is
// that which was last tracked, or null if there isn't any. If renderPromise is
// then waiting, the result is not valid.
export function trackChapterScopes(
  prev: ScopeTrackState | null,
  state: ScopeTrackState & Pick<XulswordState, 'scroll'>,
  renderPromise: RenderPromise,
): ScopeTrackResult | null {
  const { panels, isPinned, scroll } = state;
  let { location } = state;
  const keys = state.keys.slice();

  const tracking: number[] = [];
  panels.forEach((m, i) => {
    if (hasScopes(m) && !isPinned[i]) tracking.push(i);
  });
  if (!tracking.length) return null;

  const mod = (i: number) => panels[i] as string;
  const isValid = (i: number) => {
    const key = keys[i];
    return !!key && moduleScopes(mod(i), renderPromise).keys.has(key);
  };
  const hasScope = (i: number) =>
    hasChapterScope(mod(i), keys[i], renderPromise);

  // These panels need a new key (even if their key didn't change).
  const joining = tracking.filter(
    (i) =>
      !isValid(i) ||
      (prev &&
        keys[i] === prev.keys[i] &&
        (panels[i] !== prev.panels[i] || prev.isPinned[i])),
  );

  const keyChanged = tracking.filter(
    (i) =>
      prev &&
      !prev.isPinned[i] &&
      keys[i] !== prev.keys[i] &&
      !joining.includes(i),
  );
  const locationChanged = !!prev && !sameVerse(location, prev.location);

  // Panels that were never shown must wait until their modules are loaded.
  if (renderPromise.waiting()) return null;

  const result: ScopeTrackResult = {};
  const source = keyChanged.find(hasScope);
  let following: number[];
  let sameAs: number | undefined;
  if (source !== undefined) {
    // A chapter was selected.
    sameAs = source;
    following = tracking.filter((i) => i !== source);
    const newloc = scopeLocation(
      mod(source),
      keys[source] as string,
      state,
      renderPromise,
    );
    if (newloc && !sameVerse(newloc, location)) {
      location = newloc;
      result.location = newloc;
      result.selection = null;
      result.scroll = { ...(scroll ?? {}), verseAt: 'top' };
    }
  } else if (locationChanged) {
    // (a chapter that has no scope may be selected, until the next change)
    following = tracking.filter((i) => !keyChanged.includes(i));
  } else {
    following = joining;
    // (a chapter that was left behind by the location must not be followed)
    sameAs = tracking.find(
      (i) =>
        !joining.includes(i) &&
        hasScope(i) &&
        (!location ||
          findChapter(mod(i), location, keys[i], renderPromise) === keys[i]),
    );
  }

  following.forEach((i) => {
    const current = isValid(i) ? keys[i] : null;
    const key =
      (sameAs !== undefined &&
        findSameChapter(
          mod(i),
          mod(sameAs),
          keys[sameAs] as string,
          location,
          renderPromise,
        )) ||
      (location && findChapter(mod(i), location, current, renderPromise));
    if (key) keys[i] = key;
    else if (!current) {
      // Then any chapter is better than none.
      const { chapters } = moduleScopes(mod(i), renderPromise);
      if (chapters.length) keys[i] = chapters[0].key;
    }
  });
  if (diff(state.keys, keys)) result.keys = keys;

  return Object.keys(result).length ? result : null;
}

// Components which show viewport panels must call this after each update.
export function syncChapterScopes(
  component: React.Component<any, any> & {
    trackedScopes: ScopeTrackState | null;
    trackedScopesPending: boolean;
  },
) {
  doUntilDone((renderPromise) => {
    // Until a result has been applied, state is older than trackedScopes.
    if (component.trackedScopesPending) return;
    const { trackedScopes: prev } = component;
    const state = component.state as ScopeTrackState &
      Pick<XulswordState, 'scroll'>;
    const { panels, keys, isPinned, location } = state;
    if (
      prev &&
      prev.panels === panels &&
      prev.keys === keys &&
      prev.isPinned === isPinned &&
      prev.location === location
    )
      return;
    const result = trackChapterScopes(prev, state, renderPromise);
    if (!renderPromise.waiting()) {
      component.trackedScopes = {
        panels,
        keys: result?.keys ?? keys,
        isPinned,
        location: result?.location ?? location,
      };
      if (result) {
        if (Build.isDevelopment) {
          log.debug(`syncChapterScopes setState:`, result);
        }
        component.trackedScopesPending = true;
        component.setState(result, () => {
          component.trackedScopesPending = false;
          syncChapterScopes(component);
        });
      }
    }
  });
}
