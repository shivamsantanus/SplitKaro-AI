// expo-sharing opens the app with `<scheme>://expo-sharing` when text is shared into it.
export function isShareUrl(url: string) {
  return /^[a-z][\w+.-]*:\/\/expo-sharing(?:[/?#]|$)/i.test(url);
}
