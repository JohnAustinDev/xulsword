import React from 'react';
import {
  clone,
  diff,
  findTreeNode,
  gbAncestorIDs,
  ofClass,
  stringHash,
} from '../../../common.ts';
import C from '../../../constant.ts';
import { G, GI } from '../../G.ts';
import RenderPromise from '../../renderPromise.ts';
import {
  audioGenBookNode,
  chooserGenbks,
  containerScrollTo,
} from '../../common.ts';
import { Hbox, Vbox } from '../libxul/boxes.tsx';
import { addClass, delayHandler } from '../libxul/xul.tsx';
import TreeView, { forEachNode } from '../libxul/treeview.tsx';
import '../chooser/chooser.css';
import './genbookChooser.css';

import type { AudioPlayerFileGB, AudioPlayerFileVK } from '../../../type.ts';
import type { Tree, TreeNodeInfo } from '@blueprintjs/core';
import type {
  RenderPromiseComponent,
  RenderPromiseState,
} from '../../renderPromise.ts';
import type { XulProps } from '../libxul/xul.tsx';
import type { XulswordState } from '../xulsword/xulsword.tsx';

// The GenbookChooser uses a TreeView to show the Table Of Contents of those
// unpinned panels that contain general book modules. The keys prop optionally
// selects a chapter of each general book. The focusPanel is an index into
// panels to choose one general book's selected key to be scrolled to when
// GenbookChooser is mounted, or when a key was changed by something other than
// the chooser.

export type GenbookChooserProps = {
  panels: Array<string | null>;
  isPinned: boolean[];
  keys?: Array<string | null>;
  focusPanel?: number | null;
  onAudioClick: (
    selection: AudioPlayerFileVK | AudioPlayerFileGB | null,
    e: React.SyntheticEvent,
  ) => void;
  xulswordState: React.Component<any, XulswordState>['setState'];
} & XulProps;

export type GenbookChooserState = RenderPromiseState & {
  expandedIDs: string[][];
};

export default class GenbookChooser
  extends React.Component<GenbookChooserProps, GenbookChooserState>
  implements RenderPromiseComponent
{
  treeNodes: Record<string, TreeNodeInfo[]>;

  finishedScrolling: boolean;

  treeRef: Record<string, React.RefObject<Tree | null>>;

  // The last key to be selected by the user using the chooser.
  selected: { panelIndex: number; key: string } | null;

  renderPromise: RenderPromise;

  loadingRef: React.RefObject<HTMLDivElement | null>;

  constructor(props: GenbookChooserProps) {
    super(props);
    const { panels } = props;

    this.state = {
      expandedIDs: panels.map(() => []),
      renderPromiseID: 0,
    };

    this.finishedScrolling = false; // scroll once after mount

    this.treeNodes = {};
    this.treeRef = {};
    this.selected = null;

    this.expandKeyParents = this.expandKeyParents.bind(this);
    this.onNodeClick = this.onNodeClick.bind(this);
    this.scrollToSelection = this.scrollToSelection.bind(this);
    this.needsTreeParent = this.needsTreeParent.bind(this);

    this.loadingRef = React.createRef();
    this.renderPromise = new RenderPromise(this, this.loadingRef);
  }

  componentDidMount() {
    const { renderPromise, scrollToSelection } = this;
    scrollToSelection();
    renderPromise.dispatch();
  }

  componentDidUpdate(prevProps: GenbookChooserProps) {
    const { props, renderPromise, scrollToSelection, selected } = this;
    const { keys } = props;
    // Scroll again when a key is changed by something other than the chooser,
    // such as a change of location, but never move the tree after a click.
    if (
      diff(prevProps.keys, keys) &&
      !(selected && keys?.[selected.panelIndex] === selected.key)
    ) {
      this.selected = null;
      this.finishedScrolling = false;
    }
    scrollToSelection();
    renderPromise.dispatch();
  }

  scrollToSelection() {
    const { props, treeNodes, treeRef, loadingRef, expandKeyParents } = this;
    const { keys, panels, focusPanel } = props;
    if (keys && !this.finishedScrolling) {
      // Find each panelIndex that may be scrolled to.
      const panelIndexes = panels.reduce((p, m, i) => {
        const tnk = [m, i].join('.');
        if (
          keys[i] &&
          tnk in treeNodes &&
          findTreeNode(keys[i], treeNodes[tnk])
        )
          p.push(i);
        return p;
      }, [] as number[]);
      // Expand and scroll to one.
      if (panelIndexes.length) {
        let panelIndex = typeof focusPanel === 'number' ? focusPanel : -1;
        if (!panelIndexes.includes(panelIndex)) [panelIndex] = panelIndexes;
        expandKeyParents(panelIndex);
        setTimeout(() => {
          const key = keys[panelIndex];
          if (key) {
            const elem =
              treeRef[
                [panels[panelIndex], panelIndex].join('.')
              ]?.current?.getNodeContentElement(key);
            if (elem && loadingRef.current) {
              const container = loadingRef.current.querySelector(
                '.scroll-parent',
              ) as HTMLElement | null;
              containerScrollTo(container, elem);
            }
          }
        }, 1);
        // Allow some time for multiple renders to scroll until finished. Then
        // scrolling must be stopped to allow the user to manipulate the
        // chooser tree.
        delayHandler(
          this,
          () => (this.finishedScrolling = true),
          [],
          1000,
          'finishedScrollingTO',
        );
      }
    }
  }

  needsTreeParent(panelIndex: number): boolean {
    const { props, treeNodes } = this;
    const { panels, isPinned } = props;
    const treekey = [panels[panelIndex], panelIndex].join('.');
    return (
      chooserGenbks(panels, isPinned).length > 1 &&
      treeNodes[treekey].length > 1
    );
  }

  // Expand parents of key nodes if they are collapsed.
  expandKeyParents(panelIndex: number) {
    const { props, state, treeNodes, needsTreeParent } = this;
    const { expandedIDs } = clone(state);
    const { panels, keys } = props;
    const module = panels[panelIndex];
    const key = keys && keys[panelIndex];
    const treekey = [module, panelIndex].join('.');
    const nodes = treeNodes[treekey];
    if (nodes && key) {
      const expanded: string[] = expandedIDs[panelIndex]?.slice() ?? [];
      if (module && needsTreeParent(panelIndex)) {
        expanded.push(module);
      }
      const ancestors = gbAncestorIDs(key);
      if (ancestors) {
        ancestors.forEach((id) => expanded.push(id));
      }
      expandedIDs[panelIndex] = [...new Set(expanded)];
      if (diff(state.expandedIDs, expandedIDs)) this.setState({ expandedIDs });
    }
  }

  onNodeClick(
    node: TreeNodeInfo,
    _nodePath: number[],
    e: React.MouseEvent<HTMLElement>,
  ) {
    const { onAudioClick } = this.props;
    if (
      'nodeData' in node &&
      node.nodeData &&
      !ofClass('bp6-tree-node-label', e.target)
    ) {
      onAudioClick(node.nodeData as AudioPlayerFileGB | null, e);
      e.stopPropagation();
    }
  }

  render() {
    const {
      props,
      state,
      treeRef,
      treeNodes,
      renderPromise,
      loadingRef,
      onNodeClick,
      needsTreeParent,
    } = this;
    const {
      panels,
      isPinned,
      keys,
      xulswordState: xulswordStateHandler,
    } = props;
    const { expandedIDs } = state;

    const genbkPanels = chooserGenbks(panels, isPinned);
    const treekeys = (groupIndex: number): [string | null, number] => {
      const [panelIndex] = genbkPanels[groupIndex];
      const module = panels[panelIndex];
      return [module, panelIndex];
    };

    // Build any treeNodes that have not been built yet. Each treekey has a
    // treeNode list, and is only built once and reused.
    genbkPanels.forEach((_group, i) => {
      const tks = treekeys(i);
      const treekey = tks.join('.');
      if (!treeNodes[treekey] || !treeNodes[treekey].length) {
        treeNodes[treekey] = [];
        const [m] = tks;
        const t = (m && m in G.Tab && G.Tab[m]) || null;
        if (m && t && t.type === C.GENBOOK) {
          const childNodes = GI.genBookTreeNodes([], renderPromise, m);
          if (childNodes.length) {
            forEachNode(childNodes, (node) =>
              // render Promise is not needed here, because audioGenBookNode()
              // only results in GI calls to GI.genBookTreeNodes, which must
              // already be cached in order to reach this point.
              audioGenBookNode(node, m, node.id.toString(), renderPromise),
            );
            treeNodes[treekey] = childNodes;
            this.finishedScrolling = false; // need to scroll again now.
          }
          treeRef[treekey] = React.createRef();
        }
      }
    });

    return (
      <Vbox
        pack="start"
        domref={loadingRef}
        {...addClass(`chooser genbook-chooser`, props)}
      >
        <Hbox className="fadetop" />

        <Hbox className="chooser-container" flex="20">
          <div className="scroll-parent">
            {genbkPanels.map((group, i) => {
              const [panelIndex] = group;
              const tks = treekeys(i);
              const treekey = tks.join('.');
              const [m] = tks;
              if (m) {
                const t = (m in G.Tab && G.Tab[m]) || null;
                let childNodes: TreeNodeInfo[] = treeNodes[treekey];
                // If there are multiple genbks in the chooser, each genbk root
                // node must have a single child.
                if (needsTreeParent(panelIndex)) {
                  childNodes = [
                    {
                      id: m,
                      label: t?.label || m,
                      className: t?.labelClass || 'cs-LTR_DEFAULT',
                      hasCaret: true,
                      childNodes,
                    },
                  ];
                }
                const key = (keys && keys[panelIndex]) || m;
                return (
                  <TreeView
                    key={stringHash(panelIndex, i, childNodes)}
                    initialState={childNodes}
                    selectedIDs={key ? [key] : []}
                    expandedIDs={expandedIDs[panelIndex]}
                    noAutoScroll={true}
                    onSelection={(sel) => {
                      if (sel[0]) {
                        this.selected = { panelIndex, key: sel[0].toString() };
                      }
                      xulswordStateHandler(newState(panelIndex, sel));
                    }}
                    onExpansion={(exids) => {
                      this.setState((prevState) => {
                        const { expandedIDs: expIDs } = clone(prevState);
                        expIDs[panelIndex] = exids.map((d) => d.toString());
                        return { expandedIDs: expIDs };
                      });
                    }}
                    onNodeClick={onNodeClick}
                    treeRef={treeRef[treekey]}
                  />
                );
              }
              return null;
            })}
          </div>
        </Hbox>

        <Hbox flex="1" className="fadebot" />
      </Vbox>
    );
  }
}

// Return a function to update the xulsword keys state according to a given selection.
function newState(panelIndex: number, selection: Array<string | number>) {
  return (prevState: XulswordState) => {
    let { keys } = prevState;
    keys = keys.slice();
    if (selection[0]) keys[panelIndex] = selection[0].toString();
    return { keys };
  };
}
