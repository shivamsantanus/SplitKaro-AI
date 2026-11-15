import { StatusBar } from 'expo-status-bar';

import type { ColorScheme } from '@/theme/palette';

// One place decides the status-bar icons: light over an ink header or in dark mode, dark otherwise. Stack
// routes report whether their top is ink when they gain focus (`screenListeners` in the layouts), and the
// theme reports the scheme. Stacked <StatusBar> components didn't restore after a card push between the
// nested stacks (Phase 12), so nothing else may render one.
let inkOnTop = false;
let scheme: ColorScheme = 'light';

function apply() {
  StatusBar.setStyle(inkOnTop || scheme === 'dark' ? 'light' : 'dark', true);
}

export function setInkOnTop(next: boolean) {
  inkOnTop = next;
  apply();
}

export function setStatusBarScheme(next: ColorScheme) {
  scheme = next;
  apply();
}
