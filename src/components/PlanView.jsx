import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeMark from '../rehypeMark.js';
import { extractHeadings, rehypeHeadingIds } from '../headings.js';
import { calloutClass } from '../callouts.js';
import { testCaseIds, useProgress } from '../progress.js';
import CodeBlock from './CodeBlock.jsx';
import Lightbox from './Lightbox.jsx';
import Outline from './Outline.jsx';
import SummaryView from './SummaryView.jsx';
import VerifiedView from './VerifiedView.jsx';
import { tabFromUrl, writeTabToUrl } from '../tab.js';

const VIEW_KEY = 'plan-view';
// Summary is the default; the full plan is one click away.
// A ?tab= in the URL wins over the remembered view.
const loadView = () => {
  const fromUrl = tabFromUrl();
  if (fromUrl) return fromUrl;
  try { return localStorage.getItem(VIEW_KEY) || 'summary'; } catch { return 'summary'; }
};

export default function PlanView({ plan, terms }) {
  const [zoom, setZoom] = useState(null);
  const [view, setView] = useState(loadView);
  const changeView = useCallback((v) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ }
    writeTabToUrl(v);
  }, []);
  const scrollRoot = useRef(null);
  const headings = useMemo(() => extractHeadings(plan.body), [plan.body]);
  const rehypePlugins = useMemo(() => [rehypeHeadingIds, [rehypeMark, { terms }]], [terms]);
  const testCases = useMemo(() => testCaseIds(headings), [headings]);
  const { done, toggle } = useProgress(plan.id);
  const components = useMemo(() => ({
    p: ({ node, children }) => <p className={calloutClass(node)}>{children}</p>,
    h2: ({ id, children }) => (
      <h2 id={id} className={testCases.has(id) ? 'case-heading' : undefined}>
        {testCases.has(id) && (
          <input type="checkbox" checked={done.has(id)} onChange={() => toggle(id)} aria-label="Mark as tested" />
        )}
        {children}
      </h2>
    ),
    h3: ({ id, children }) => (
      <h3 id={id} className={testCases.has(id) ? 'case-heading' : undefined}>
        {testCases.has(id) && (
          <input type="checkbox" checked={done.has(id)} onChange={() => toggle(id)} aria-label="Mark as tested" />
        )}
        {children}
      </h3>
    ),
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>,
    img: ({ src, alt }) => (
      <img src={src} alt={alt} className="zoomable" onClick={() => setZoom({ src, alt })} />
    ),
  }), [testCases, done, toggle]);

  // New plan or view: start from the top.
  useEffect(() => { scrollRoot.current?.scrollTo(0, 0); }, [plan.id, view]);
  // The summary only renders the test cases, so the outline lists only those.
  const outline = useMemo(
    () => (view === 'summary' ? headings.filter((h) => testCases.has(h.id)) : view === 'verified' ? [] : headings),
    [view, headings, testCases],
  );

  return (
    <div className="content" ref={scrollRoot}>
      {zoom && <Lightbox {...zoom} onClose={() => setZoom(null)} />}
      <main>
        <h1 className="plan-title">{plan.title}</h1>
        <p className="meta">
          <a href={`https://github.com/${plan.repo}/issues/${plan.issue}`} target="_blank" rel="noopener noreferrer">
            {plan.repo}#{plan.issue}
          </a>
          {plan.source && <> · <a href={plan.source} target="_blank" rel="noopener noreferrer">original comment</a></>}
        </p>
        <div className="view-bar">
          <span className="view-bar-label">View</span>
          <div className="view-switch" role="group" aria-label="View">
            <button type="button" className={view === 'summary' ? 'active' : ''} aria-pressed={view === 'summary'} onClick={() => changeView('summary')}>
              Summary<span className="view-hint">do / test / expect</span>
            </button>
            <button type="button" className={view === 'full' ? 'active' : ''} aria-pressed={view === 'full'} onClick={() => changeView('full')}>
              Full plan<span className="view-hint">everything</span>
            </button>
            {plan.verified && (
              <button type="button" className={view === 'verified' ? 'active' : ''} aria-pressed={view === 'verified'} onClick={() => changeView('verified')}>
                Verified<span className="view-hint">input / output / match</span>
              </button>
            )}
          </div>
        </div>
        {view === 'verified' && plan.verified
          ? <VerifiedView verified={plan.verified} />
          : view === 'summary' || (view === 'verified' && !plan.verified)
          ? <SummaryView plan={plan} terms={terms} done={done} toggle={toggle} onZoom={setZoom} />
          : <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>{plan.body}</ReactMarkdown>}
      </main>
      <Outline key={view} headings={outline} scrollRoot={scrollRoot} testCases={testCases} done={done} toggle={toggle} />
    </div>
  );
}
