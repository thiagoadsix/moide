import { collectVisibleSessionIds } from '../../lib/pane-tree';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../ui/resizable';
import { useContextualTour } from '../../tours';
import { LeafPaneView } from './LeafPaneView';
import type { PaneViewProps } from './types';

export function PaneView(props: PaneViewProps) {
  const { node, multiplePanes } = props;

  useContextualTour('panes', multiplePanes || collectVisibleSessionIds(node).size > 0);

  if (node.type === 'leaf') {
    return <LeafPaneView {...props} node={node} />;
  }

  return (
    <ResizablePanelGroup
      orientation={node.orientation}
      className="min-h-0 min-w-0 flex-1"
      onLayoutChanged={(layout) => {
        const sizes: [number, number] = [
          layout[node.children[0].id] ?? node.sizes[0],
          layout[node.children[1].id] ?? node.sizes[1],
        ];
        props.onSizesChange(node.id, sizes);
      }}
    >
      <ResizablePanel id={node.children[0].id} defaultSize={`${node.sizes[0]}%`} className="flex min-h-0 min-w-0">
        <PaneView {...props} node={node.children[0]} />
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id={node.children[1].id} defaultSize={`${node.sizes[1]}%`} className="flex min-h-0 min-w-0">
        <PaneView {...props} node={node.children[1]} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
