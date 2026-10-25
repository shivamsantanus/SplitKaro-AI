import { isShareUrl } from '@/sharing/share-url';

// expo-sharing opens the app with `splitkaroai://expo-sharing`, which isn't a screen. A cold start lands on Home;
// a share into the running app navigates nowhere (expo-router skips an empty path). Either way the signed-in
// layout then opens the shared text (useIncomingShare).
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (!isShareUrl(path)) return path;
  return initial ? '/' : '';
}
