import { useCallback, useEffect, useState } from 'react';

const loadSet = (key) => {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { return new Set(); }
};

const saveSet = (key, set) => {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* ignore */ }
};

// Test cases are the h3 headings under the "Test Cases" h2, or the
// "Test Case N: ..." h2 headings.
export function testCaseIds(headings) {
  const ids = new Set();
  let inCases = false;
  for (const h of headings) {
    if (h.level <= 2) {
      inCases = h.level === 2 && /^test cases$/i.test(h.text);
      if (h.level === 2 && !inCases && /^test case\b/i.test(h.text)) ids.add(h.id);
    } else if (inCases && h.level === 3) ids.add(h.id);
  }
  return ids;
}

// Persisted Set<string> in localStorage (per browser).
export function useStoredSet(key) {
  const [items, setItems] = useState(() => loadSet(key));
  useEffect(() => { setItems(loadSet(key)); }, [key]);

  const toggle = useCallback((id) => {
    setItems((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      saveSet(key, next);
      return next;
    });
  }, [key]);

  const set = useCallback((id, on) => {
    setItems((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      saveSet(key, next);
      return next;
    });
  }, [key]);

  return { items, toggle, set };
}

// Checked test cases per plan, kept in localStorage (per browser).
export function useProgress(planId) {
  const { items: done, toggle } = useStoredSet(`test-progress:${planId}`);
  return { done, toggle };
}
