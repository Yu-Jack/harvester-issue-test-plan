export const TABS = ['summary', 'full', 'verified'];

// Tab requested in the URL: "/?tab=verified#harvester-11900" or "#harvester-11900?tab=verified".
export function tabFromUrl() {
  const fromHash = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?')) : '';
  const t = new URLSearchParams(location.search).get('tab') || new URLSearchParams(fromHash).get('tab');
  return TABS.includes(t) ? t : null;
}

// Keeps ?tab= in the address bar in sync so the link can be shared (no history entry).
export function writeTabToUrl(tab) {
  const url = new URL(location.href);
  url.searchParams.set('tab', tab);
  history.replaceState(null, '', url);
}
