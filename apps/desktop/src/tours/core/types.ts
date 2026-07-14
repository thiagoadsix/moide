// Actions the app exposes to tour steps (e.g. open the settings panel before a step runs).
// Kept generic and app-owned so the engine never imports app components.
export interface TourActions {
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  // Guided "panes" tour: split the focused pane so the close-pane step has a
  // second pane to point at (the close button only renders with >=2 panes).
  // Idempotent — repeated calls (e.g. navigating back to the step) reuse the
  // same demo pane. `endPaneDemo` removes it when the tour finishes/skips.
  startPaneDemo: () => void;
  endPaneDemo: () => void;
}

export interface TourStep {
  // Value of the target element's data-tour attribute, e.g. 'sidebar.new-workspace'.
  target: string;
  // i18n keys (pt-BR strings resolved by the app's I18nProvider).
  titleKey: string;
  bodyKey: string;
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'auto';
  // Optional side effect run before the step activates (open a panel, navigate, etc.).
  before?: (actions: TourActions) => void | Promise<void>;
}

export interface TourDefinition {
  id: string;
  // Bump to re-offer a tour after significant content changes.
  version: number;
  nameKey: string;
  descriptionKey: string;
  steps: TourStep[];
  // Optional cleanup run once when the tour finishes or is skipped, to undo any
  // demo state a step's `before` set up (e.g. remove the panes tour's demo pane).
  onEnd?: (actions: TourActions) => void;
}
