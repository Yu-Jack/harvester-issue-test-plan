import { useEffect, useRef, useState } from 'react';

// Fenced code block with a copy button. Copies the rendered text (textContent),
// so search highlights (<mark>) inside the block don't leak into the clipboard.
export default function CodeBlock({ children }) {
  const pre = useRef(null);
  const [state, setState] = useState('idle'); // idle | copied | failed

  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(t);
  }, [state]);

  const copy = async () => {
    const text = (pre.current?.textContent ?? '').replace(/\n$/, '');
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="code-block">
      <pre ref={pre}>{children}</pre>
      <button type="button" className={`copy-btn ${state}`} onClick={copy} aria-label="Copy code">
        {state === 'copied' ? 'Copied!' : state === 'failed' ? 'Failed' : 'Copy'}
      </button>
    </div>
  );
}
