import type { TourDefinition } from './types';

// Declarative tour content. Adding or changing a tour touches only this file
// plus its i18n strings (src/i18n/translations.ts) and the matching data-tour
// anchors in the components. The engine and provider never import this file;
// App injects `tours` into TourProvider.
//
// data-tour anchors used here (components must expose these exact values):
//   onboarding: sidebar.new-workspace, sidebar.adapter-picker,
//               sidebar.session-list, pane.area, sidebar.settings
//   settings:   settings.section-general, settings.section-git,
//               settings.section-adapters
//   panes:      pane.split, pane.close
export const tours: TourDefinition[] = [
  {
    id: 'onboarding',
    version: 1,
    nameKey: 'tour.onboarding.name',
    descriptionKey: 'tour.onboarding.description',
    steps: [
      {
        target: 'sidebar.new-workspace',
        titleKey: 'tour.onboarding.newWorkspace.title',
        bodyKey: 'tour.onboarding.newWorkspace.body',
        placement: 'right',
      },
      {
        target: 'sidebar.adapter-picker',
        titleKey: 'tour.onboarding.adapterPicker.title',
        bodyKey: 'tour.onboarding.adapterPicker.body',
        placement: 'right',
      },
      {
        target: 'sidebar.session-list',
        titleKey: 'tour.onboarding.sessionList.title',
        bodyKey: 'tour.onboarding.sessionList.body',
        placement: 'right',
      },
      {
        target: 'pane.area',
        titleKey: 'tour.onboarding.paneArea.title',
        bodyKey: 'tour.onboarding.paneArea.body',
        placement: 'top',
      },
      {
        target: 'sidebar.settings',
        titleKey: 'tour.onboarding.settings.title',
        bodyKey: 'tour.onboarding.settings.body',
        placement: 'right',
      },
    ],
  },
  {
    id: 'settings',
    version: 1,
    nameKey: 'tour.settings.name',
    descriptionKey: 'tour.settings.description',
    steps: [
      {
        target: 'settings.section-general',
        titleKey: 'tour.settings.general.title',
        bodyKey: 'tour.settings.general.body',
        placement: 'right',
        before: (a) => a.openSettings('general'),
      },
      {
        target: 'settings.section-git',
        titleKey: 'tour.settings.git.title',
        bodyKey: 'tour.settings.git.body',
        placement: 'right',
        before: (a) => a.openSettings('git'),
      },
      {
        // Adapter settings sections are dynamic and may be absent when no adapter
        // declares settings fields; the engine auto-skips a step with a missing target.
        target: 'settings.section-adapters',
        titleKey: 'tour.settings.adapters.title',
        bodyKey: 'tour.settings.adapters.body',
        placement: 'right',
        before: (a) => a.openSettings(),
      },
    ],
  },
  {
    id: 'panes',
    version: 1,
    nameKey: 'tour.panes.name',
    descriptionKey: 'tour.panes.description',
    // The close-pane step points at a button that only exists with >=2 panes,
    // so the first step splits a demo pane into existence; onEnd removes it.
    onEnd: (a) => a.endPaneDemo(),
    steps: [
      {
        target: 'pane.split',
        titleKey: 'tour.panes.split.title',
        bodyKey: 'tour.panes.split.body',
        placement: 'bottom',
        before: (a) => a.startPaneDemo(),
      },
      {
        target: 'pane.close',
        titleKey: 'tour.panes.close.title',
        bodyKey: 'tour.panes.close.body',
        placement: 'bottom',
      },
    ],
  },
];
