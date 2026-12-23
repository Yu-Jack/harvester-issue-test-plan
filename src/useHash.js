import { useEffect, useState } from 'react';

// Plan id from the hash; ignores an optional "?tab=..." suffix.
const read = () => location.hash.slice(1).split('?')[0];

export function useHash() {
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const on = () => setHash(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}
