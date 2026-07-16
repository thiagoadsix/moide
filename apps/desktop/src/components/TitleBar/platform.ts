/** No official low-effort Tauri API for this without pulling in the OS
 * plugin — UA/platform sniffing is the standard lightweight workaround for
 * a single "is this macOS" check in a custom title bar. */
export function isMacOS(): boolean {
  const platform = navigator.platform || navigator.userAgent;
  return /mac/i.test(platform);
}
