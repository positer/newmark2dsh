/**
 * Client half of Newmark Core.
 *
 * Two components, one bundle:
 *
 *   **MemoryLab** owns the left-column entry and the presentation window.
 *   `sidebar.panellist` carries the id `memory-lab` and `main` carries the same
 *   key, so the sidebar renders the button and dispatches to our panel. The
 *   presentation is the Memory Lab itself — the overview graph, the detail tag
 *   graph with its component preview, the tag and component search, reset and
 *   reindex — rendered by this plugin's own renderer, from ONE snapshot, with a
 *   generation guard so a stale snapshot can never replace a newer one.
 *
 *   **ComputerUse** deliberately registers no entry, no panel and no overlay: it
 *   is an implicit capability, and its client surface is nothing at all. The
 *   takeover stroke is a native topmost click-through window owned by the Host
 *   half that covers the whole screen — it must live outside the DSH window, so
 *   the page neither draws it nor learns about it. Nothing here can therefore go
 *   stale, and the stroke needs no page load to appear or to clear.
 *
 * ## Where the snapshot comes from — no server, no port
 *
 * The Host half contributes an index injection, so the shell's own HTML carries
 * the snapshot as the page global this module reads. Nothing here opens a
 * channel, and nothing here imports a harness package: the only shared
 * dependencies are React from the platform module table, the `slots` service,
 * the theme tokens and that global.
 *
 * A page global is fixed once it has been written, so 重置 (reset) and 重建索引
 * (reindex) re-read the current state by asking the shell for its own index
 * document again and reading the globals out of that response — the same route and
 * the same injection the page loaded with. The shell is never reloaded: it keeps
 * its state, and this panel alone re-renders.
 */
window.__ModuleLoader__.load({
  id: 'newmark2dsh',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const normalizeClientLocale = value => {
      if (typeof value !== 'string') return null;
      const primary = value.trim().toLowerCase().split('-')[0];
      return primary === 'en' ? 'en' : primary === 'zh' ? 'zh' : null;
    };
    let activeLocale = (() => {
      if (typeof window !== 'undefined') {
        const direct = normalizeClientLocale(window.__NEWMARK_LOCALE__)
          || normalizeClientLocale(window.__NEWMARK_CORE__?.locale)
          || normalizeClientLocale(window.__NEWMARK_NEWMATE__?.locale)
          || normalizeClientLocale(window.__NEWMARK_MEMORYLAB__?.locale);
        if (direct) return direct;
      }
      if (typeof document !== 'undefined') {
        const lang = normalizeClientLocale(document.documentElement?.getAttribute?.('lang'));
        if (lang) return lang;
      }
      return 'zh';
    })();
    const localeListeners = new Set();
    const getLocale = () => activeLocale;
    const subscribeLocale = listener => {
      localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    };
    const setActiveLocale = value => {
      const next = normalizeClientLocale(value);
      if (!next || next === activeLocale) return activeLocale;
      activeLocale = next;
      for (const listener of [...localeListeners]) {
        try { listener(); } catch {}
      }
      return activeLocale;
    };
    const useLocale = () => React.useSyncExternalStore(subscribeLocale, getLocale, getLocale);
    const tr = (zh, en, locale = activeLocale) => (locale === 'en' ? en : zh);
    const NEWMATE_SLIDER_CSS = `@layer newmate-controls {
      .newmate-size-control { box-sizing:border-box; width:260px; max-width:100%; padding:12px; color:var(--dsw-alias-label-primary); font:inherit; }
      .newmate-size-heading,.newmate-size-limits { display:flex; justify-content:space-between; gap:16px; }
      .newmate-size-heading { margin-bottom:12px; font-size:13px; line-height:20px; }
      .newmate-size-limits { font-size:11px; line-height:14px; opacity:.65; margin-top:6px; }
      .newmate-size-control input { display:block; width:100%; margin:0; cursor:pointer; accent-color:var(--dsw-alias-label-primary); }
      .newmate-size-control output { font-variant-numeric:tabular-nums; min-width:46px; text-align:right; }
    }`;

    function NewMatePetMenuControl(){const locale=useLocale();return h('div',{style:{display:'grid',gap:2,padding:6,minWidth:180}},h('button',{type:'button',role:'menuitem',className:'newmate-pet-action','data-newmate-action':'stop-companion',style:{textAlign:'left',padding:'10px 14px',border:0,borderRadius:7,background:'transparent',color:'inherit',font:'inherit'}},tr('退出伴随','Quit Companion',locale)),h('button',{type:'button',role:'menuitem',className:'newmate-pet-action','data-newmate-action':'settings',style:{textAlign:'left',padding:'10px 14px',border:0,borderRadius:7,background:'transparent',color:'inherit',font:'inherit'}},tr('打开设置','Open Settings',locale)));}
        function NewMateSizeControl({value=1,onChange,disabled=false,title}) {
      const locale=useLocale();
      const label=title||tr('NewMate 大小','NewMate Size',locale);
      const percent=Math.round(value*1000)/10;
      return h('div',{className:'newmate-size-control','data-newmate-size':''},
        h('div',{className:'newmate-size-heading'},h('span',null,label),h('output',{'data-newmate-output':''},percent+'%')),
        h('input',{type:'range',min:30,max:300,step:.1,value:percent,disabled,'aria-label':tr('NewMate 大小倍率','NewMate Size Scale',locale),'data-newmate-slider':'',onChange:event=>onChange?.(Number(event.target.value)/100)}),
        h('div',{className:'newmate-size-limits'},h('span',null,'30%'),h('span',null,'300%')));
    }


    /**
     * The harness's Markdown renderer, when the shell has it.
     *
     * A component body is Markdown, and often LaTeX. Rendering it as preformatted text is
     * what the pane used to do, and it is what the pane must keep doing when this resolve
     * fails — an older shell, or a build that does not carry the primitives. So the require
     * is guarded here, ONCE, at module scope: the answer is a value the render path reads,
     * not a throw it has to catch.
     *
     * `MarkdownText` is the whole thing — Markdown AND maths are one component, because the
     * package parses with `mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()]`
     * (`dsh-client-ui-primitives/lib/index.js:10739`). It is what the harness's own tool
     * cards render through (`dsh-client-ui-tool/lib/client.js:9`, `:1362`). The package's
     * `exports` map is `"." -> ./lib/index.js`, so a bare require is the supported way in.
     */
    let MarkdownText = null, UpdateModal = null, UpdateButton = null;
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
      UpdateModal = primitives?.Modal;
      UpdateButton = primitives?.Button;
      if (primitives && typeof primitives.MarkdownText === 'function') MarkdownText = primitives.MarkdownText;
    } catch (error) {
      MarkdownText = null;
    }

    /**
     * The chrome MarkdownText reads off its labels prop, and the only keys it reads.
     *
     * Two reads exist in the shipped package and BOTH are unguarded, so `undefined` is not
     * a safe argument — this is measured off the installed bundle, not inferred from the
     * types:
     *
     *   - `renderCode` reads `context.labels.code.copyLabel`, `.copiedLabel` and
     *     `.toolbarLabels` (`lib/index.js:11361-11363`). It runs for EVERY fenced code
     *     block, which a memory body may easily contain, so a bare `{}` throws there.
     *   - `renderFootnoteSection` reads `context.labels.footnotes` (`:11661`). It runs only
     *     when a footnote was referenced AND defined — it returns at `:11654` otherwise —
     *     but a body that carries one reaches it.
     *
     * `toolbarLabels` is read one level deeper, by `CodeToolbar`
     * (`:9459`, `:9468`, `:9488`): `codeLabel`, `wrapLabel`, `unwrapLabel`. Those three are
     * the smallest set that satisfies the read; the shape below is the reference adapter's
     * from the shipped caller (`dsh-client-ui-tool/lib/client.js:1098-1118`), spelled out
     * rather than imported so this pane owes the tool plugin nothing.
     *
     * FROZEN ON PURPOSE. `MarkdownText` memoises on the identity of `labels`, and its own
     * docs say a new identity "discards the streaming render cache mid-message"
     * (`:11796`). A fresh object per render would re-parse the body every time the pane
     * re-renders — and this pane re-renders on every selection change.
     */
    const PREVIEW_MARKDOWN_LABELS = Object.freeze({
      code: Object.freeze({
        copyLabel: '复制',
        copiedLabel: '已复制',
        toolbarLabels: Object.freeze({ codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消自动换行' }),
      }),
      footnotes: '脚注',
    });
    const PREVIEW_MARKDOWN_LABELS_EN = Object.freeze({
      code: Object.freeze({
        copyLabel: 'Copy',
        copiedLabel: 'Copied',
        toolbarLabels: Object.freeze({ codeLabel: 'Code', wrapLabel: 'Wrap', unwrapLabel: 'Unwrap' }),
      }),
      footnotes: 'Footnotes',
    });

    /**
     * One component body, rendered.
     *
     * It reads as nothing at all when the body is empty, which is the pane's existing
     * behaviour for a store with no body — a blank reading pane says "no memory" rather
     * than rendering an empty document.
     *
     * `variant="compact"` is not decoration. The default `body` variant is document
     * typography: 32px block margins on every heading (`markdown/MarkdownText.module.css`)
     * inside a column that is `min(420px, 40%)` wide and sits beside the graph — a body of
     * five headings would spend most of the pane on whitespace. `compact` is the variant the
     * package documents for exactly this ("`variant="compact"` uses secondary text sizing,
     * uniform bold headings, and tight block spacing", `:11805-11807`), and it sets
     * `max-width: 100%` on itself and scrolls code blocks in their own box instead of
     * widening the pane.
     */
    function PreviewBody({ text }) {
      const locale = useLocale();
      const body = String(text == null ? '' : text);
      if (body === '') return null;
      if (MarkdownText) {
        const LABELS = locale === 'en' ? PREVIEW_MARKDOWN_LABELS_EN : PREVIEW_MARKDOWN_LABELS;
        return h(
          'div',
          { className: 'ml-preview-doc' },
          h(MarkdownText, { text: body, labels: LABELS, variant: 'compact' }),
        );
      }
      return h('pre', null, body);
    }

    const PANEL_ID = 'memory-lab';
    /** The page global the Host half's index injection writes. */
    /** The core row's global: the shared Newmark root and the platform. */
const CORE_GLOBAL = '__NEWMARK_CORE__';
/** The MemoryLab row's global: the store snapshot. Its presence is the switch. */
const MEMORYLAB_GLOBAL = '__NEWMARK_MEMORYLAB__';
/** The ComputerUse row's global: the lease mirror. Its presence is the switch. */
const COMPUTERUSE_GLOBAL = '__NEWMARK_COMPUTERUSE__';
/** The agent-api row's global: the host profile. Its presence is the switch. */
const AGENTAPI_GLOBAL = '__NEWMARK_AGENTAPI__';
/** Used in diagnostics, so an absent injection still names the global it looked for. */
const SNAPSHOT_GLOBAL = CORE_GLOBAL;

/** The lease an unmounted ComputerUse row implies. */
const FREE_LEASE = { held: false, ownerId: '', mouseMode: 'real', ttlMs: 0, remainingMs: 0 };

/**
 * Compose the four row globals into one payload.
 *
 * Returns `undefined` when no row published anything, which is the signal that the
 * Host half's injection did not run at all — the Client half then fails open and
 * registers every seat, because an absent page global is a harness problem rather
 * than a user switching a component off. When the core global *is* present, a
 * missing component global means exactly what it says: that component is off.
 */
function readPageGlobals() {
  if (typeof window === 'undefined') return undefined;
  const core = window[CORE_GLOBAL];
  const memory = window[MEMORYLAB_GLOBAL];
  const automation = window[COMPUTERUSE_GLOBAL];
  const api = window[AGENTAPI_GLOBAL];
  if (!core && !memory && !automation && !api) return undefined;
  return {
    ...(memory || {}),
    ok: memory ? memory.ok === true : true,
    root: (memory && memory.root) || (core && core.root) || '',
    platform: (core && core.platform) || '',
    generatedAt: (memory && memory.generatedAt) || (core && core.generatedAt) || '',
    components: { memoryLab: Boolean(memory), computerUse: Boolean(automation), agentApi: Boolean(api), newMate: Boolean(window.__NEWMARK_NEWMATE__), heartBeat: Boolean(window.__NEWMARK_HEARTBEAT__) },
    computerUse: automation || FREE_LEASE,
    agentApi: api || null,
  };
}
    const CAMERA_DEFAULT = 0.88;
    const DOT_MODE_SCALE = 0.28;

    /* ------------------------------------------------------------------ styles */

    const CSS = `
.ml-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
.ml-topbar { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex-shrink: 0; }
.ml-tabs { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); }
.ml-tab { height: 26px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.ml-tab:hover { color: var(--dsw-alias-label-primary); }
.ml-tab.active { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: 600; }
.ml-search { position: relative; flex: 1; min-width: 120px; max-width: 420px; }
.ml-search input { width: 100%; height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; }
.ml-search input:focus { outline: none; border-color: var(--dsw-alias-border-l2); }
.ml-results { position: absolute; top: 32px; left: 0; right: 0; z-index: 5; max-height: 280px; overflow: auto; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-overlay); box-shadow: 0 10px 30px rgb(0 0 0 / 22%); }
.ml-result { display: block; width: 100%; text-align: left; padding: 7px 10px; border: 0; border-bottom: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; cursor: pointer; }
.ml-result:hover { background: var(--dsw-alias-bg-layer-2); }
.ml-result-kind { color: var(--dsw-alias-label-secondary); font-size: 11px; margin-left: 6px; }
.ml-spacer { flex: 1; }
.ml-btn { height: 28px; padding: 0 12px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; cursor: pointer; }
.ml-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.ml-btn:disabled { opacity: .55; cursor: progress; }
.ml-body { flex: 1; min-height: 0; display: flex; }
.ml-graph { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(140px, 1fr) minmax(160px, 1.15fr) minmax(140px, 1fr); gap: 10px; padding: 14px; overflow: auto; }
.ml-col { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.ml-col-title { font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
.ml-node { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; cursor: pointer; text-align: left; }
.ml-node:hover { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); }
.ml-node.selected { border-color: var(--dsw-alias-brand-primary); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
.ml-node-count { font-size: 11px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.ml-center .ml-node { padding: 9px 12px; font-size: 13px; }
.ml-empty { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 6px 2px; }
.ml-preview { width: min(420px, 40%); flex-shrink: 0; border-left: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; min-height: 0; }
.ml-preview-head { padding: 12px 14px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.ml-preview-title { font-size: 13px; font-weight: 600; }
.ml-preview-desc { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 4px; line-height: 1.5; }
.ml-preview-tags { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 5px; }
.ml-tag { padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); font-size: 11px; color: var(--dsw-alias-label-secondary); }
.ml-preview-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px; }
/* The plain-text path, and NOT dead: this is what the pane renders when the shell cannot
   give us the primitives (see MarkdownText in the factory). The pre keeps the body
   readable AND selectable there, which is the whole reason the fallback exists rather
   than rendering nothing. On the rendered path the only <pre> in the pane belongs to a
   fenced code block inside the markdown document, and that one wears the primitives' own
   md-code-block class instead of this bare selector. */
.ml-preview-body pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-primary); }
/* The rendered document. min-width: 0 is what stops a wide table or an unbreakable token
   from widening the flex row instead of scrolling inside the pane; MarkdownText's own
   .compact rule carries max-width: 100% for the same reason. */
.ml-preview-doc { min-width: 0; }
.ml-overview { position: relative; flex: 1; min-width: 0; overflow: hidden; }
.ml-overview svg { display: block; width: 100%; height: 100%; cursor: grab; }
.ml-overview svg:active { cursor: grabbing; }
.ml-link { fill: none; stroke-width: 1; }
.ml-link.parent { stroke: var(--dsw-alias-state-warn-primary); opacity: .5; }
.ml-link.child { stroke: var(--dsw-alias-state-success-primary); opacity: .45; }
.ml-flow { fill: none; stroke-width: 1.4; stroke-dasharray: 5 9; animation: ml-flow 1.6s linear infinite; }
.ml-flow.parent { stroke: var(--dsw-alias-state-warn-primary); }
.ml-flow.child { stroke: var(--dsw-alias-state-success-primary); }
@keyframes ml-flow { to { stroke-dashoffset: -56; } }
.ml-ovnode { cursor: pointer; }
.ml-ovnode circle { fill: var(--dsw-alias-bg-layer-2); stroke: var(--dsw-alias-border-l2); }
.ml-ovnode.root circle { fill: var(--dsw-alias-brand-primary); stroke: var(--dsw-alias-brand-primary); }
.ml-ovnode.anchor circle { fill: var(--dsw-alias-state-warn-primary); stroke: var(--dsw-alias-state-warn-primary); }
.ml-ovnode.leaf circle { fill: var(--dsw-alias-state-success-primary); stroke: var(--dsw-alias-state-success-primary); }
.ml-ovnode text { fill: var(--dsw-alias-label-secondary); font-size: 10px; pointer-events: none; }
.ml-ovnode.focus circle { stroke: var(--dsw-alias-label-primary); stroke-width: 2; }
.ml-ovnode.focus text { fill: var(--dsw-alias-label-primary); font-weight: 600; }
.ml-ovnode.dim { opacity: .18; }
.ml-toolbar { position: absolute; top: 12px; right: 14px; display: flex; gap: 6px; align-items: center; padding: 5px 8px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); }
.ml-zoom { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); min-width: 38px; text-align: center; }
/* flex-wrap and overflow-wrap are here because this line now carries the outcome of a
 * judgement as well as the store's own numbers: a failure clause is a sentence, and a sentence
 * that cannot wrap in an 11 px status bar is a sentence nobody can read. */
.ml-status { display: flex; align-items: center; gap: 8px; padding: 7px 14px; border-top: 1px solid var(--dsw-alias-border-l1); font-size: 11px; color: var(--dsw-alias-label-secondary); flex-shrink: 0; flex-wrap: wrap; overflow-wrap: anywhere; }
.ml-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.ml-status[data-state="ready"] .ml-dot { background: var(--dsw-alias-state-success-primary); }
.ml-status[data-state="error"] .ml-dot { background: var(--dsw-alias-state-error-primary); }
.ml-status[data-state="loading"] .ml-dot { background: var(--dsw-alias-state-warn-primary); }
.ml-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
/* The rebuild light bar: one slow, continuous black-and-white gradient travelling around the
 * MemoryLab panel's border.
 *
 * The first version of this was wrong, and wrong in a way worth recording. It used a repeating
 * linear gradient with hard stops on four separate edges, travelling 64 px per lap over
 * 3000 ms. Hard stops produce dashes, four edges produce four independent runs, and a 3000 ms
 * lap is fast — so what it drew was discrete black-and-white segments stepping around the
 * frame with visible seams at every corner. What is wanted is one unbroken gradient, flowing
 * slowly around the whole border.
 *
 * So it is a single element now. A conic gradient sweeps continuously around the perimeter
 * instead of four straight edges meeting at corners; an @property registration makes its angle
 * animatable, which a plain custom property cannot be; and two mask layers XORed together cut
 * the middle out, leaving a 2 px ring over the panel. One revolution takes 9 s on purpose — a
 * gradient that hurries reads as a progress bar, and this is a state, not a measurement.
 *
 * THIS IS NOT TAKEOVER GEOMETRY, and the distinction is load-bearing. The takeover stroke is a
 * native topmost click-through Win32 window owned by the Host half, covering the whole screen
 * and living outside DSH's window entirely; the Client half draws no part of it, and must not.
 * This is a 2 px border on this panel, drawn in the DOM, lit only while a rebuild runs. Both
 * are black-and-white and both wind around an edge, which is the family resemblance; that is
 * where it stops. The bundle's gate asserts the absence of the TAKEOVER (its surface, its
 * marquee, the overlay), not the absence of a gradient — an earlier version of that check
 * banned a CSS function by name and so failed on this panel's own progress bar, which is
 * mis-scoped rather than strict.
 *
 * (No backticks in this block, deliberately: the stylesheet is a template literal, and a
 * backtick in a comment ends the string. The same mistake, one character over, already cost a
 * round when a slash-star inside a path closed a block comment early.)
 *
 * It shows only while a rebuild is running — a bar that is always lit says nothing. Honours
 * prefers-reduced-motion, because a perpetual animation is exactly what that query is for, and
 * this is decoration on a state the button already reports in words. */
@property --ml-lap-angle { syntax: '<angle>'; initial-value: 0deg; inherits: false; }
.ml-lap {
  position: absolute; inset: 0; z-index: 9; pointer-events: none;
  padding: 2px; border-radius: inherit;
  opacity: 0; transition: opacity 200ms cubic-bezier(0.16,1,0.3,1);
  background: conic-gradient(from var(--ml-lap-angle), #000000, #ffffff, #000000, #ffffff, #000000);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  animation: ml-lap-sweep 9000ms linear infinite;
}
.ml-busy .ml-lap { opacity: 1; }
@keyframes ml-lap-sweep { to { --ml-lap-angle: 360deg; } }
@media (prefers-reduced-motion: reduce) {
  .ml-lap { animation: none; }
}
`;

    /* ------------------------------------------------------------------- store */

    /**
     * The panel owns one snapshot and one generation token. The token is a plain
     * closure counter, so an older in-flight response can never overwrite a newer
     * snapshot — the parent's `generation` rule, kept here as the same mechanism.
     */
    /**
     * Read the Host half's injected snapshot, synchronously.
     *
     * The injection lands in `<head>` before the plugin loader boots, so the
     * store can start ready instead of starting on a loading placeholder that the
     * first effect then replaces. `loadVisualization` still re-reads it on open
     * and on reset, which is where the generation guard matters.
     */
    function readInjected() {
      const payload = typeof window !== 'undefined' ? readPageGlobals() : undefined;
      if (!payload || payload.ok !== true) return null;
      const index = payload.index || {};
      return {
        phase: 'ready',
        error: '',
        relationshipVersion: String(payload.relationshipVersion || ''),
        loadedAt: Number(payload.loadedAt) || Date.now(),
        components: Array.isArray(index.components) ? index.components : [],
        tags: index.tags && typeof index.tags === 'object' ? index.tags : {},
        contents: payload.contents && typeof payload.contents === 'object' ? payload.contents : {},
        /** Kept so the ComputerUse lease can be read from the same snapshot. */
        payload,
        reindexError: String(payload.reindexError || ''),
        refreshError: '',
        /**
         * What the judgement half of the last rebuild DID — read from the Host half, never
         * composed here.
         *
         * It is present only on the answer to a rebuild request, because it is a fact about that
         * action and not about the store: the Host runs the deterministic rebuild and then submits
         * the ask to the agent core, and reports the two halves separately. `status` says which of
         * them happened, `label` is the one clause this panel prints, and `attempted` says whether
         * a run was even asked for. A plain read carries `null`, so 重置 cannot leave a stale
         * judgement clause standing next to a store that was never re-judged.
         *
         * `payload.judge` — whether a judge is REACHABLE — is deliberately not mirrored into this
         * state. It used to be, and nothing read it once the strip that warned about it was
         * removed: a switch mirror beside an outcome that already names the switch is dead state,
         * and dead state is what a later reader wires something to by mistake.
         */
        judgement: payload.judgement && typeof payload.judgement === 'object' ? payload.judgement : null,
        root: String(payload.root || ''),
        generatedAt: String(payload.generatedAt || ''),
      };
    }

    /* --------------------------------------------------- re-reading the snapshot */

    /** The route the MemoryLab Host half serves its current snapshot on. */
    const SNAPSHOT_ROUTE = '/newmark-memorylab/snapshot';

    /**
     * The four globals the Host half injects into the served page index.
     *
     * `window.__NEWMARK_MEMORYLAB__` is the store snapshot, and the other three carry
     * the shared root, the platform, the ComputerUse lease mirror and the agent-api host
     * profile — the same four `readPageGlobals()` composes into the payload every renderer
     * reads. All four are listed here, not only the one the panel re-reads: a page re-read
     * that restored three globals of four would leave whichever component was left out
     * reporting the state of the page before the reload.
     */
    const INJECTED_GLOBALS = [CORE_GLOBAL, MEMORYLAB_GLOBAL, COMPUTERUSE_GLOBAL, AGENTAPI_GLOBAL];

    /**
     * Pull the injected globals out of a served index document.
     *
     * Each row writes one `<script>window.NAME=<json>;</script>`, and the JSON is
     * escaped by `embedJson`, which turns every `<` into `\u003c` — so the body of
     * one injection can never contain `</script>` and the element's own end is a
     * safe terminator.
     */
    function readInjectedFromHtml(html) {
      const found = {};
      for (const name of INJECTED_GLOBALS) {
        const marker = `window.${name}=`;
        const at = html.indexOf(marker);
        if (at === -1) continue;
        const end = html.indexOf('</script>', at);
        if (end === -1) continue;
        const body = html.slice(at + marker.length, end).trim().replace(/;$/, '');
        try {
          found[name] = JSON.parse(body);
        } catch {
          /* a global this half cannot parse is left exactly as it was */
        }
      }
      return found;
    }

    /**
     * Ask the Host half for the store as it is now, or as it is after a rebuild.
     *
     * This is the read the panel's two actions need and the one thing an index
     * injection cannot do: a tap is a pure html-to-html transform, so it can never
     * see a request, and a page global is fixed once written. The route lives on the
     * same `webServer` service the Host half already injects and is registered and
     * disposed with the MemoryLab component, so asking it is asking the component
     * that owns the store — and `reindex=1` is the only way to ask for the rebuild
     * itself rather than for whatever a page render happens to do.
     */
    async function readFromHost({ rebuild }) {
      const response = await fetch(rebuild ? `${SNAPSHOT_ROUTE}?reindex=1` : SNAPSHOT_ROUTE, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      if (!response || response.ok !== true) throw new Error(`HTTP ${response ? response.status : 'no response'}`);
      const payload = await response.json();
      if (!payload || payload.ok !== true) throw new Error(String((payload && payload.error) || 'the Host half reported no snapshot'));
      return payload;
    }

    /**
     * Fallback read: ask the shell for its own index document and take the globals
     * out of it.
     *
     * A page global is fixed once it has been written, so the only way to get a
     * fresh one is a freshly rendered index — which is what this asks for. It is the
     * fallback and not the primary path because rendering the index runs the Host
     * half's staleness check rather than anything the panel asked for, so it cannot
     * tell 重置 and 重建索引 apart; it exists so that a Host half older than this
     * bundle (HMR swaps the client) still gives both actions a working read. Nothing
     * here opens a channel of its own, and this half never asks the page to reload
     * itself: the shell keeps its state while this panel re-renders.
     */
    async function refreshFromShell() {
      if (typeof window === 'undefined') throw new Error('no page to re-read: this panel is not running in a browser');
      if (typeof fetch !== 'function') {
        throw new Error('this page cannot fetch the shell index, so the panel keeps the snapshot the page loaded with');
      }
      const target =
        window.location && typeof window.location.pathname === 'string' && window.location.pathname ? window.location.pathname : '/';
      const response = await fetch(target, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { accept: 'text/html' },
      });
      if (!response || response.ok !== true) {
        throw new Error(`the shell index answered HTTP ${response ? response.status : 'nothing'}`);
      }
      const html = await response.text();
      const found = readInjectedFromHtml(html);
      if (!found[MEMORYLAB_GLOBAL]) {
        throw new Error(`the served index carried no ${MEMORYLAB_GLOBAL} injection, so there was nothing fresh to read`);
      }
      // Publish what came back exactly as a page load would, so every later
      // synchronous read of these globals sees the same state this render used.
      for (const [name, value] of Object.entries(found)) window[name] = value;
      return found;
    }

    const listeners = new Set();
    let snapshot =
      readInjected() ?? {
        phase: 'loading',
        error: '',
        relationshipVersion: '',
        loadedAt: 0,
        components: [],
        tags: {},
        contents: {},
        payload: null,
        reindexError: '',
        refreshError: '',
        judgement: null,
        servedBy: 'page-global',
        rebuildResult: null,
        root: '',
        generatedAt: '',
      };
    let generation = 0;
    let inflight = 0;

    function emit(patch) {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) listener();
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function getSnapshot() {
      return snapshot;
    }

    function useMemoryLab() {
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }

    /**
     * Take ONE snapshot.
     *
     * `source: 'page'` reads the page global the Host half injected when the shell
     * served this page: synchronous, no request, and what the panel opens on.
     *
     * `source: 'host'` asks the MemoryLab component for the store as it is NOW —
     * `rebuild: true` asks it to rebuild the index first — and falls back to the
     * page-index re-read if that route is not there. A failed read is never fatal
     * and never silent: the panel keeps the snapshot it has and reports the failure
     * in `refreshError`.
     *
     * Called when the panel opens, when the user resets, and when the user asks for
     * a rebuild — never on a click, a tag navigation, a drag or a zoom, all of which
     * read the retained graph.
     */
    async function loadVisualization({ reason, source = 'page', rebuild = false }) {
      if (inflight > 0) return;
      const token = ++generation;
      inflight += 1;
      emit({ phase: 'loading', error: '', refreshError: '', reason });
      try {
        let refreshError = '';
        let servedBy = source === 'host' ? 'route' : 'page-global';
        let rebuildResult = null;
        if (source === 'host') {
          try {
            const fresh = await readFromHost({ rebuild });
            if (token !== generation) return; // superseded: a newer snapshot owns the panel
            // Hot installation can start the client after the shell HTML was served.
            // Recover the host snapshot without asking the user to reload the application.
            if (typeof window !== 'undefined') window[MEMORYLAB_GLOBAL] = fresh;
            rebuildResult = fresh.result || null;
            emit({
              phase: 'ready',
              error: '',
              refreshError: '',
              servedBy,
              rebuildResult,
              relationshipVersion: String(fresh.relationshipVersion || ''),
              loadedAt: Number(fresh.loadedAt) || Date.now(),
              components: Array.isArray(fresh.index && fresh.index.components) ? fresh.index.components : [],
              tags: fresh.index && typeof fresh.index.tags === 'object' ? fresh.index.tags : {},
              contents: fresh.contents && typeof fresh.contents === 'object' ? fresh.contents : {},
              root: String(fresh.root || ''),
              generatedAt: String(fresh.generatedAt || ''),
              reindexError: String(fresh.reindexError || ''),
              // The judgement half of the action this read asked for, as the Host half reported
              // it. Absent on a plain read — see `readInjected()`.
              judgement: fresh.judgement && typeof fresh.judgement === 'object' ? fresh.judgement : null,
              // The store fields are the fresh ones; the switch states and the lease
              // mirror still come from the page globals this page was served with.
              payload: { ...(readPageGlobals() || {}), ...fresh },
              reason,
            });
            return;
          } catch (error) {
            refreshError = error instanceof Error ? error.message : String(error);
            servedBy = 'page-global';
            // The route is the only read that can be asked for a rebuild, so say
            // which read the panel is on when it falls back to the other one.
            try {
              await refreshFromShell();
            } catch (fallbackError) {
              const detail = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
              refreshError = `${refreshError}; the page re-read failed too: ${detail}`;
            }
          }
        }
        const payload = typeof window !== 'undefined' ? readPageGlobals() : undefined;
        if (!payload) {
          throw new Error(
            `the page global ${SNAPSHOT_GLOBAL} is absent: the Host half's index injection did not run. Reload once after enabling the plugin, and check the Host log for a failed injection.`,
          );
        }
        if (payload.ok !== true) throw new Error(String(payload.error || 'the Host half reported no snapshot'));
        if (token !== generation) return; // superseded: a newer snapshot owns the panel
        const index = payload.index || {};
        emit({
          phase: 'ready',
          error: '',
          refreshError,
          servedBy,
          rebuildResult,
          relationshipVersion: String(payload.relationshipVersion || ''),
          loadedAt: Number(payload.loadedAt) || Date.now(),
          components: Array.isArray(index.components) ? index.components : [],
          tags: index.tags && typeof index.tags === 'object' ? index.tags : {},
          contents: payload.contents && typeof payload.contents === 'object' ? payload.contents : {},
          root: String(payload.root || ''),
          generatedAt: String(payload.generatedAt || ''),
          reindexError: String(payload.reindexError || ''),
          /* The page-index fallback carries no judgement, because it did not ask for one: the
           * path it took renders the shell's index, and the Host's rendering rebuild performs
           * no run. Leaving the previous clause standing would report a judgement this read
           * never made. */
          judgement: null,
          payload,
          reason,
        });
      } catch (error) {
        if (token !== generation) return;
        emit({
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
          reason,
        });
      } finally {
        inflight -= 1;
      }
    }

    /**
     * 重建索引 — one action in two halves, asked for in one request.
     *
     * The Host half runs the deterministic rebuild FIRST and then submits the judgement to the
     * agent core, and reports the two separately. This half's whole part is to ask for that
     * action, show that it is running, and render what came back: it composes no prompt, runs
     * nothing, and has no tool context by construction — which is why the run happens on the
     * other side of this route.
     *
     * Neither half is faked. A rebuild that failed comes back as `reindexError`, a judgement that
     * did not happen comes back as `judgement.status` with its own `label`, and a read that failed
     * leaves the panel saying so. The stale clause from the previous action is cleared on the way
     * in, so a running judgement is never shown beside an old result.
     */
    async function reindex() {
      emit({ reindexing: true, error: '', judgement: null });
      try {
        await loadVisualization({ reason: 'reindex', source: 'host', rebuild: true });
      } finally {
        emit({ reindexing: false });
      }
    }

    /* -------------------------------------------------------------- derivation */

    /** Tag names present as nodes, sorted, matching the parent's tag dictionary. */
    function tagNames(tags) {
      return Object.keys(tags || {}).sort();
    }

    function tagOf(tags, name) {
      const value = tags?.[name];
      return value && typeof value === 'object'
        ? {
            parents: Array.isArray(value.parents) ? value.parents.filter((p) => !!tags[p]) : [],
            children: Array.isArray(value.children) ? value.children.filter((c) => !!tags[c]) : [],
            components: Array.isArray(value.components) ? value.components : [],
            aliases: Array.isArray(value.aliases) ? value.aliases : [],
          }
        : { parents: [], children: [], components: [], aliases: [] };
    }

    /** Root tags: no parent that still exists — the parent's own definition. */
    function rootTags(tags) {
      return tagNames(tags).filter((name) => tagOf(tags, name).parents.length === 0);
    }

    function componentOf(components, slug) {
      return (components || []).find((entry) => entry && entry.slug === slug) || null;
    }

    function formatTime(ms) {
      if (!ms) return '—';
      const date = new Date(ms);
      return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
    }

    /* ------------------------------------------------------------- overview view */

    /**
     * The overview's core rendering, ported completely.
     *
     * Everything the Newmark overview does is here: the anchor/root/tag/leaf/addon
     * classification and radial seeding, the two edge kinds, the bounded rotating
     * repulsion with per-kind springs and ambient drift at 72% velocity retention,
     * the 50 ms dirty-frame scheduler, the 0.28 zoom-dots threshold, the four focus
     * modes, camera pan with a synchronous compositor transform, pointer-anchored
     * wheel zoom, toggleable selection and the dot-mode tooltip.
     *
     * It renders imperatively inside a thin React wrapper on purpose: a declarative
     * re-render per frame would reconcile every node and both paths of every edge on
     * every tick and visibly stutter on a large graph.
     */

    const OVERVIEW = {
      /** Root tags seed on the inner ellipse; everything else on the outer one. */
      ROOT_RX: 240,
      ROOT_RY: 184,
      TAG_RX: 330,
      TAG_RY: 248,
      /** Components sit on the widest ellipse with a phase offset. */
      COMPONENT_RX: 390,
      COMPONENT_RY: 280,
      COMPONENT_PHASE: 0.35,
      /** Repulsion samples at most this many rotating peers per node per frame. */
      FANOUT_MAX: 24,
      /** Pair force softening and strength. */
      SOFTENING: 700,
      REPULSION: 52000,
      /** Per-kind spring rest length, hard length and stiffness. */
      SPRING: {
        anchor: { wanted: 220, maxLen: 310, k: 0.018 },
        component: { wanted: 135, maxLen: 220, k: 0.018 },
        child: { wanted: 165, maxLen: 250, k: 0.018 },
      },
      /** Velocity retention per step: 0.72 keeps 72%, doubling the older damping. */
      RETENTION: 0.72,
      /** Ambient drift keeps the graph visibly alive instead of converging. */
      DRIFT_PHASE: 0.00075,
      DRIFT_MAG: 0.045,
      DRIFT_PULL: 0.0007,
      DRIFT_GOLDEN: 1.618,
      /** Frame budget: ~20 FPS, and unthrottled while the user is panning. */
      FRAME_INTERVAL_MS: 50,
      /** Below this scale every node collapses to a coloured dot. */
      DOT_SCALE: 0.28,
      /** Auto-centring step per frame while a focus is held and the camera is not manual. */
      CENTER_STEP: 0.06,
    };

    const FOCUS_MODES = ['both', 'parents', 'children', 'direct'];

    /**
     * Build the graph: anchor at the origin, root tags on the inner ellipse, every
     * other tag on the outer ellipse, components on the widest one, with
     * `'child'` edges for anchor→root and parent→tag and `'component'` edges for
     * tag→component. Edge ids are namespaced `anchor` / `tag:<t>` / `component:<s>`.
     */
    function buildOverviewGraph(tags, components) {
      const tagNames = Object.keys(tags || {}).sort();
      const nodes = [{ id: 'anchor', name: 'Memory Lab', type: 'Anchor', cls: 'anchor', x: 0, y: 0, vx: 0, vy: 0, fixed: true }];
      const edges = [];
      const exists = (tag) => Boolean(tags && tags[tag]);

      for (let i = 0; i < tagNames.length; i += 1) {
        const tag = tagNames[i];
        const node = tagOf(tags, tag);
        const parents = node.parents.filter(exists);
        const children = node.children.filter(exists);
        const cls = parents.length ? (children.length ? 'tag' : 'leaf') : 'root';
        const ring = parents.length ? 2 : 1;
        const angle = (i / Math.max(1, tagNames.length)) * Math.PI * 2;
        nodes.push({
          id: `tag:${tag}`,
          name: tag,
          tag,
          type: cls === 'root' ? 'Root tag' : 'Tag',
          cls,
          x: Math.cos(angle) * (150 + ring * 90),
          y: Math.sin(angle) * (120 + ring * 64),
          vx: 0,
          vy: 0,
        });
        if (!parents.length) edges.push(['anchor', `tag:${tag}`, 'child']);
        for (const parent of parents) edges.push([`tag:${parent}`, `tag:${tag}`, 'child']);
        for (const slug of [...node.components].filter((s) => componentOf(components, s)).sort()) {
          edges.push([`tag:${tag}`, `component:${slug}`, 'component']);
        }
      }

      const total = (components || []).length;
      for (let j = 0; j < total; j += 1) {
        const entry = components[j];
        const angle = ((j + OVERVIEW.COMPONENT_PHASE) / Math.max(1, total)) * Math.PI * 2;
        nodes.push({
          id: `component:${entry.slug}`,
          name: String(entry.name || entry.slug),
          slug: entry.slug,
          type: 'Component',
          cls: 'addon',
          x: Math.cos(angle) * OVERVIEW.COMPONENT_RX,
          y: Math.sin(angle) * OVERVIEW.COMPONENT_RY,
          vx: 0,
          vy: 0,
        });
      }

      const incoming = new Map();
      const outgoing = new Map();
      for (let index = 0; index < edges.length; index += 1) {
        const [from, to] = edges[index];
        if (!incoming.has(to)) incoming.set(to, []);
        incoming.get(to).push(index);
        if (!outgoing.has(from)) outgoing.set(from, []);
        outgoing.get(from).push(index);
      }
      return { nodes, edges, incoming, outgoing, tagCount: tagNames.length, componentCount: total };
    }

    /**
     * The four focus modes. `parents` walks inbound edges recursively, `children`
     * walks outbound ones, `direct` is one hop each way and `both` is the default.
     */
    function overviewFocus(graph, focusId, mode) {
      if (!focusId) return null;
      const nodeIds = new Set([focusId]);
      const edgeIdxs = new Set();
      const parents = new Set();
      const children = new Set();

      const walk = (lookup, collect, recursive) => {
        const queue = [focusId];
        const seen = new Set([focusId]);
        while (queue.length) {
          const current = queue.shift();
          for (const index of lookup.get(current) || []) {
            const [from, to] = graph.edges[index];
            const next = from === current ? to : from;
            edgeIdxs.add(index);
            collect.add(index);
            if (recursive && !seen.has(next)) {
              seen.add(next);
              nodeIds.add(next);
              queue.push(next);
            }
          }
        }
      };

      if (mode === 'parents') walk(graph.incoming, parents, true);
      else if (mode === 'children') walk(graph.outgoing, children, true);
      else if (mode === 'direct') {
        walk(graph.incoming, parents, false);
        walk(graph.outgoing, children, false);
      } else {
        walk(graph.incoming, parents, true);
        walk(graph.outgoing, children, true);
      }
      return { nodeIds, edgeIdxs, parents, children };
    }

    /** The overview's own styles; DSH tokens, no Newmark material reproduced. */
    const OVERVIEW_CSS = `
.ml-stage { position: relative; flex: 1; min-width: 0; overflow: hidden; contain: strict; cursor: grab; touch-action: none; }
.ml-stage:active { cursor: grabbing; }
.ml-stage-svg { position: absolute; inset: 0; width: 100%; height: 100%; }
/* An untracked link is a plain white line. A tracked one is coloured by what it
   connects: the parent chain amber, the subtree green. Order matters — the child
   and parent rules come after hot so their stroke wins over the base, and the
   child rule comes last so a subtree link is green and not amber. */
.ml-edge { fill: none; stroke-width: 1; stroke: var(--dsw-alias-label-primary); stroke-linecap: round; opacity: .5; }
.ml-edge.dim { opacity: .08; }
.ml-edge.hot { stroke-width: 1.45; opacity: .9; }
.ml-edge.parent { stroke: var(--dsw-alias-state-warn-primary); }
.ml-edge.child { stroke: var(--dsw-alias-state-success-primary); }
.ml-flow { fill: none; stroke-width: 1.7; stroke-dasharray: 16 760; stroke: var(--dsw-alias-brand-primary); animation: ml-flow 0.95s linear infinite; }
.ml-flow.parent { stroke: var(--dsw-alias-state-warn-primary); }
.ml-flow.child { stroke: var(--dsw-alias-state-success-primary); }
@keyframes ml-flow { to { stroke-dashoffset: -210; } }
.ml-nodes { position: absolute; inset: 0; }
.ml-ovnode { position: absolute; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px 0 7px; max-width: 150px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 11px; white-space: nowrap; transform: translate(-50%, -50%); cursor: pointer; transition: opacity 150ms cubic-bezier(0.16,1,0.3,1), border-color 150ms cubic-bezier(0.16,1,0.3,1); }
.ml-ovnode.anchor { height: 32px; border-color: var(--dsw-alias-brand-primary); }
.ml-ovnode.dim { opacity: .18; }
.ml-ovnode.focus { border-color: var(--dsw-alias-label-primary); box-shadow: 0 0 0 3px color-mix(in oklab, var(--dsw-alias-brand-primary) 22%, transparent); }
.ml-ovdot { width: 9px; height: 9px; border-radius: 50%; flex: 0 0 auto; background: var(--dsw-alias-brand-primary); }
.ml-ovnode.root .ml-ovdot, .ml-ovnode.anchor .ml-ovdot { background: var(--dsw-alias-state-warn-primary); }
.ml-ovnode.leaf .ml-ovdot { background: var(--dsw-alias-state-success-primary); }
.ml-ovnode.addon .ml-ovdot { background: var(--dsw-alias-label-secondary); }
.ml-stage.zoom-dots .ml-ovnode { width: 10px; height: 10px; padding: 0; border: 0; background: transparent; box-shadow: none; }
.ml-stage.zoom-dots .ml-ovnode .ml-ovdot { width: 10px; height: 10px; }
.ml-stage.zoom-dots .ml-ovlabel { display: none; }
.ml-tip { position: absolute; z-index: 3; min-width: 130px; max-width: 220px; padding: 8px 9px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); pointer-events: none; opacity: 0; transition: opacity 150ms cubic-bezier(0.16,1,0.3,1); }
.ml-tip.show { opacity: 1; }
.ml-tip-name { font-size: 12px; font-weight: 700; }
.ml-tip-type { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.ml-ohead { position: absolute; top: 10px; left: 10px; right: 10px; z-index: 4; display: flex; align-items: center; gap: 8px; justify-content: space-between; pointer-events: none; }
.ml-ochip { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 11px; max-width: 48%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ml-oactions { display: flex; gap: 6px; align-items: center; pointer-events: auto; }
/* THE FOCUS-MODE MENU, drawn to DSH's own compact menu (ui-primitives Menu.module.css):
   4px-padded card, prominent elevation, 24px rows at --dsw-radius-sm, hover and keyboard
   focus sharing one fill, selection marked by a trailing check. Every value is a token with a
   fallback, so a theme or another plugin overrides the token rather than the rule, and a build
   that does not define the token still gets a menu that matches the panel. Namespaced under the
   ml- prefix with no bare element selectors and no !important — see the ModeMenu comment above.

   THE CARD IS AS WIDE AS ITS TEXT, not as wide as DSH's compact minimum. The shell's own compact
   list reserves 156px because its rows carry labels, icons and shortcuts; these four rows are two
   CJK characters each, so that floor left most of the card empty — the user's instruction was to
   keep the width of the text. A max-content width with no min-width floor does exactly that: the
   card shrinks to its longest row plus the 4px padding, and the rows stay full-width so hover and
   the focus fill still cover the whole card. Everything else in the card keeps DSH's metrics. */
.ml-menu-root { position: relative; display: inline-flex; }
.ml-menubtn { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; cursor: pointer; }
.ml-menubtn:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.ml-menubtn:focus-visible { outline: none; box-shadow: 0 0 0 2px color-mix(in oklab, var(--dsw-alias-brand-primary) 40%, transparent); }
.ml-menubtn-caret { flex: none; width: 0; height: 0; border-left: 3.5px solid transparent; border-right: 3.5px solid transparent; border-top: 4px solid currentColor; opacity: .65; }
.ml-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 40; box-sizing: border-box; display: flex; flex-direction: column; width: max-content; padding: 4px; border-radius: var(--dsw-radius-lg, 10px); background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay)); box-shadow: var(--dsw-elevation-prominent, 0 10px 30px rgb(0 0 0 / 22%)); -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, none); backdrop-filter: var(--dsw-menu-backdrop-filter, none); }
.ml-menuitem { display: flex; align-items: center; gap: 5px; width: 100%; min-height: 24px; padding: 2px 6px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; line-height: 17px; text-align: left; cursor: pointer; }
.ml-menuitem:hover, .ml-menuitem.active, .ml-menuitem:focus-visible { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); outline: none; }
.ml-menuitem-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ml-menucheck { flex: none; width: 12px; text-align: center; color: var(--dsw-alias-label-primary); }
`;

    /** A panel-level selection expressed as the overview's node id. */
    function selectionToNodeId(selection) {
      if (!selection || typeof selection !== 'object') return '';
      if (selection.kind === 'tag' && selection.tag) return `tag:${selection.tag}`;
      if (selection.kind === 'component' && selection.slug) return `component:${selection.slug}`;
      return '';
    }

    /**
     * THE FOCUS-MODE MENU — a DSH-styled listbox instead of a native `<select>`.
     *
     * Why it is not a `<select>` any more: a native select's CLOSED control can be styled, but its
     * OPEN list is drawn by the platform, so this control used to open a light Win32 popup inside a
     * dark themed panel — the one surface in the panel that did not follow the theme, and it could
     * not be fixed with CSS. The control is therefore an ordinary button plus a listbox card, and
     * the card is sized and coloured to DSH's own menu (`@deepseek-ai/dsh-client-ui-primitives`
     * `Menu.module.css`, the compact variant: a 4px-padded card with a prominent elevation, rows of
     * `min-height: 24px`, `padding: 2px 6px`, `--dsw-radius-sm`, 11px/17px, hover and keyboard focus
     * sharing `--dsw-alias-interactive-bg-hover`, and selection marked by a trailing check rather
     * than a second fill).
     *
     * THE ROWS CARRY THE MODE NAME AND NOTHING ELSE. An earlier revision put a one-line
     * explanation in each row ("父链与子树同时高亮" and so on). The user's instruction was to keep the
     * original titles only, and the instruction is also the better match for the menus this card is
     * copying: DSH's own rows are a label plus an optional icon or shortcut, four two-character CJK
     * words need no gloss, and a description column would make this card wider than the menus it is
     * imitating.
     *
     * COMPATIBILITY WITH OTHER PLUGINS' OVERRIDES, which is the other half of the requirement:
     *
     *   1. Every value is a THEME TOKEN, and the tokens this build may not define are read with a
     *      FALLBACK (`var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay))`). So a theme — or
     *      another plugin calling `theme.overrideTokens` — moves this menu with everything else,
     *      and a token that is absent still leaves a menu that matches the panel around it.
     *   2. Every selector is namespaced under `ml-` and no rule names a bare element type. Another
     *      plugin's stylesheet cannot match these classes by accident, and ours cannot match its
     *      markup: the rule removed here was `.ml-oactions select`, which styled an element TYPE
     *      inside a class we do not own exclusively.
     *   3. No `!important` anywhere, so a later override — ours or another plugin's — still wins by
     *      ordinary cascade order. Nothing here writes to `body`, `:root` or `*`.
     *
     * The card renders INSIDE the overview header rather than through the shell's frame-wide
     * floating seat: the header sits at the stage's top edge and the card opens downward well inside
     * it, so the stage's `contain: strict` (which would clip anything reaching its edge) never cuts
     * it, and a floating seat would add a cross-panel coordinate channel for no visible gain.
     */
    const MODE_OPTIONS = [
      { value: 'both', label: '双向', labelEn: 'Both' },
      { value: 'parents', label: '父链', labelEn: 'Parents' },
      { value: 'children', label: '子树', labelEn: 'Children' },
      { value: 'direct', label: '直接', labelEn: 'Direct' },
    ];

    function ModeMenu({ value, onChange }) {
      const locale = useLocale();
      const [open, setOpen] = React.useState(false);
      const [active, setActive] = React.useState(0);
      const rootRef = React.useRef(null);
      const buttonRef = React.useRef(null);
      const itemRefs = React.useRef([]);
      const index = Math.max(0, MODE_OPTIONS.findIndex((option) => option.value === value));
      const current = MODE_OPTIONS[index];
      const optionId = (option) => `ml-mode-${option.value}`;

      // Closing on an outside pointer and on Escape is what every menu in the shell does; the
      // listener is capture-phase so it still fires when the pointer lands on a canvas node whose
      // handler would otherwise swallow it.
      React.useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
      }, [open]);

      const close = (refocus) => {
        setOpen(false);
        if (refocus && buttonRef.current) buttonRef.current.focus();
      };

      const move = (delta) => {
        const next = (active + delta + MODE_OPTIONS.length) % MODE_OPTIONS.length;
        setActive(next);
        const node = itemRefs.current[next];
        if (node && typeof node.focus === 'function') node.focus();
      };

      const onButtonKeyDown = (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setActive(index);
          setOpen(true);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          setActive(index);
          setOpen((wasOpen) => !wasOpen);
        }
      };

      const onListKeyDown = (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          move(1);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          move(-1);
          return;
        }
        if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          move(event.key === 'Home' ? -active : MODE_OPTIONS.length - 1 - active);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onChange(MODE_OPTIONS[active].value);
          close(true);
          return;
        }
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          close(event.key === 'Escape');
        }
      };

      return h(
        'div',
        { className: 'ml-menu-root', ref: rootRef },
        h(
          'button',
          {
            className: 'ml-menubtn',
            type: 'button',
            ref: buttonRef,
            'aria-haspopup': 'listbox',
            'aria-expanded': open ? 'true' : 'false',
            'aria-controls': open ? 'ml-mode-list' : undefined,
            onClick: () => {
              setActive(index);
              setOpen((wasOpen) => !wasOpen);
            },
            onKeyDown: onButtonKeyDown,
          },
          h('span', { className: 'ml-menubtn-label' }, tr(current.label, current.labelEn, locale)),
          h('span', { className: 'ml-menubtn-caret', 'aria-hidden': 'true' }),
        ),
        open
          ? h(
              'div',
              { className: 'ml-menu', id: 'ml-mode-list', role: 'listbox', 'aria-label': 'Focus mode', onKeyDown: onListKeyDown },
              MODE_OPTIONS.map((option, optionIndex) =>
                h(
                  'button',
                  {
                    key: option.value,
                    id: optionId(option),
                    className: `ml-menuitem${optionIndex === active ? ' active' : ''}${option.value === value ? ' selected' : ''}`,
                    type: 'button',
                    role: 'option',
                    ref: (node) => {
                      itemRefs.current[optionIndex] = node;
                    },
                    'aria-selected': option.value === value ? 'true' : 'false',
                    onMouseEnter: () => setActive(optionIndex),
                    onClick: () => {
                      onChange(option.value);
                      close(true);
                    },
                    onKeyDown: onListKeyDown,
                  },
                  h('span', { className: 'ml-menuitem-label' }, tr(option.label, option.labelEn, locale)),
                  option.value === value ? h('span', { className: 'ml-menucheck', 'aria-hidden': 'true' }, '✓') : null,
                ),
              ),
            )
          : null,
      );
    }

    function OverviewView({ state, selection, onFocus, onActivate }) {
      const stageRef = React.useRef(null);
      const svgRef = React.useRef(null);
      const nodeLayerRef = React.useRef(null);
      const tipRef = React.useRef(null);
      const apiRef = React.useRef(null);
      // Held in refs so a panel re-render never rebuilds the graph or the camera.
      const focusRef = React.useRef(onFocus);
      focusRef.current = onFocus;
      const activateRef = React.useRef(onActivate);
      activateRef.current = onActivate;

      const [mode, setMode] = React.useState('both');
      const [focusId, setFocusId] = React.useState('');
      // The engine reads the mode through this ref. It is deliberately not an
      // effect dependency: the mode only changes which edges are highlighted, and
      // rebuilding the engine for that would discard the tracked node — which is
      // exactly the bug where switching 父链/子树 lost the tracking.
      const modeRef = React.useRef(mode);
      modeRef.current = mode;
      const [scaleLabel, setScaleLabel] = React.useState(Math.round(CAMERA_DEFAULT * 100));

      const graphData = React.useMemo(
        () => buildOverviewGraph(state.tags, state.components),
        // Rebuilt only when the graph actually changes, never per frame.
        [state.relationshipVersion, state.components.length, Object.keys(state.tags).length],
      );

      // Build the graph once per (graph, mode): DOM, listeners, physics, scheduler.
      React.useEffect(() => {
        const stage = stageRef.current;
        const svg = svgRef.current;
        const layer = nodeLayerRef.current;
        if (!stage || !svg || !layer) return undefined;

        const graph = graphData;
        const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
        const camera = { x: 0, y: 0, scale: CAMERA_DEFAULT };
        // Where the pointer last was, in stage coordinates. The dot-mode tooltip is placed
        // against this rather than against the node, so it appears beside what the pointer is
        // actually over. Kept as plain mutable state because it is read inside listeners that
        // were registered once and never re-created.
        const pointer = { x: 0, y: 0 };
        let focus = '';
        let panActive = false;
        let manualCamera = false;
        let running = true;
        let frameRunning = false;
        let lastFrame = 0;
        let repulsionOffset = 1;
        let cameraInitialised = false;

        // --- DOM: created once, then only mutated. No per-frame reconciliation.
        svg.replaceChildren();
        layer.replaceChildren();
        const edgePaths = graph.edges.map(() => {
          const base = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          base.setAttribute('class', 'ml-edge');
          const flow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          flow.setAttribute('class', 'ml-flow');
          flow.style.display = 'none';
          svg.appendChild(base);
          svg.appendChild(flow);
          return { base, flow };
        });
        const nodeEls = new Map();
        for (const node of graph.nodes) {
          const el = document.createElement('div');
          el.className = `ml-ovnode ${node.cls}`;
          el.tabIndex = 0;
          el.setAttribute('role', 'button');
          el.setAttribute('aria-label', `${node.type}: ${node.name}`);
          const dot = document.createElement('span');
          dot.className = 'ml-ovdot';
          const label = document.createElement('span');
          label.className = 'ml-ovlabel';
          label.textContent = node.name;
          el.append(dot, label);
          el.addEventListener('click', () => {
            // A component node carries the tag it is anchored under, so drilling into it from
            // the overview lands in that tag rather than in whichever tag sorts first. The
            // node already knows its own tag; passing it is what keeps the detail view's tag
            // context from being lost on the way in.
            const picked = node.slug
              ? { kind: 'component', slug: node.slug, ...(node.tag ? { tag: node.tag } : {}) }
              : { kind: 'tag', tag: node.tag };
            // Second click on the node that is already tracked: open its detail.
            if (focus === node.id) {
              activateRef.current?.(picked);
              return;
            }
            // First click tracks the node and stays in the overview, so a single
            // click selects and a second one drills in.
            focus = node.id;
            setFocusId(node.id);
            manualCamera = false;
            focusRef.current?.(picked);
            requestFrame();
          });
          const showTip = () => {
            if (camera.scale >= OVERVIEW.DOT_SCALE || !tipRef.current) return;
            const tip = tipRef.current;
            const stageRect = stage.getBoundingClientRect();
            const width = tip.offsetWidth || 130;
            const height = tip.offsetHeight || 44;
            const GAP = 14;

            // Beside the CURSOR, not beside the node. It used to be placed at the node's
            // screen point, and since `.ml-tip` is `position: absolute` with no transform,
            // that point became the box's top-left corner — so a 130 px box hung ~65 px to
            // the right and ~30 px below a node that, in dot mode, is a 10 px dot. The
            // tooltip looked detached from what the pointer was over.
            //
            // The preference is lower-right of the pointer; each axis flips to the other side
            // when the box would leave the stage, and the result is clamped so it can never
            // hang outside even when the pointer is in a corner.
            let left = pointer.x + GAP;
            let top = pointer.y + GAP;
            if (left + width > stageRect.width - 8) left = pointer.x - GAP - width;
            if (top + height > stageRect.height - 8) top = pointer.y - GAP - height;
            left = Math.max(8, Math.min(stageRect.width - width - 8, left));
            top = Math.max(8, Math.min(stageRect.height - height - 8, top));

            tip.style.left = `${left}px`;
            tip.style.top = `${top}px`;
            tip.querySelector('.ml-tip-name').textContent = node.name;
            tip.querySelector('.ml-tip-type').textContent = node.type;
            tip.classList.add('show');
          };
          const hideTip = () => tipRef.current?.classList.remove('show');
          el.addEventListener('mouseenter', showTip);
          el.addEventListener('mouseleave', hideTip);
          el.addEventListener('focus', showTip);
          el.addEventListener('blur', hideTip);
          layer.appendChild(el);
          nodeEls.set(node.id, el);
        }

        // --- physics
        function step(timestamp) {
          for (const node of graph.nodes) {
            node.fx = 0;
            node.fy = 0;
          }
          const count = graph.nodes.length;
          const fanout = Math.min(OVERVIEW.FANOUT_MAX, Math.max(0, count - 1));
          for (let a = 0; a < count; a += 1) {
            const nodeA = graph.nodes[a];
            for (let sample = 1; sample <= fanout; sample += 1) {
              const b = (a + repulsionOffset + sample) % count;
              if (b === a) continue;
              const nodeB = graph.nodes[b];
              const dx = nodeA.x - nodeB.x;
              const dy = nodeA.y - nodeB.y;
              const d2 = dx * dx + dy * dy + OVERVIEW.SOFTENING;
              const d = Math.sqrt(d2);
              const force = OVERVIEW.REPULSION / d2;
              if (!nodeA.fixed) {
                nodeA.fx += (dx / d) * force;
                nodeA.fy += (dy / d) * force;
              }
              if (!nodeB.fixed) {
                nodeB.fx -= (dx / d) * force;
                nodeB.fy -= (dy / d) * force;
              }
            }
          }
          repulsionOffset = count > 1 ? ((repulsionOffset + fanout) % (count - 1)) + 1 : 1;

          for (const [from, to, kind] of graph.edges) {
            const a = nodeById.get(from);
            const b = nodeById.get(to);
            if (!a || !b) continue;
            const spec = from === 'anchor' ? OVERVIEW.SPRING.anchor : kind === 'component' ? OVERVIEW.SPRING.component : OVERVIEW.SPRING.child;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.sqrt(dx * dx + dy * dy) || 1;
            const spring = (Math.min(dist, spec.maxLen) - spec.wanted) * spec.k;
            const ux = (dx / dist) * spring;
            const uy = (dy / dist) * spring;
            if (!a.fixed) {
              a.fx += ux;
              a.fy += uy;
            }
            if (!b.fixed) {
              b.fx -= ux;
              b.fy -= uy;
            }
          }

          const ambientPhase = timestamp * OVERVIEW.DRIFT_PHASE;
          for (let i = 0; i < count; i += 1) {
            const node = graph.nodes[i];
            if (node.fixed) continue;
            node.fx += -node.x * OVERVIEW.DRIFT_PULL + Math.cos(ambientPhase + i * OVERVIEW.DRIFT_GOLDEN) * OVERVIEW.DRIFT_MAG;
            node.fy += -node.y * OVERVIEW.DRIFT_PULL + Math.sin(ambientPhase + i * OVERVIEW.DRIFT_GOLDEN) * OVERVIEW.DRIFT_MAG;
            node.vx = (node.vx + node.fx) * OVERVIEW.RETENTION;
            node.vy = (node.vy + node.fy) * OVERVIEW.RETENTION;
            node.x += node.vx;
            node.y += node.vy;
          }
        }

        /**
         * A node's position on screen, in the BASE camera.
         *
         * During a drag the CSS transform carries the live offset, so the movement lands in the
         * same tick as the pointer instead of waiting for the next frame. Paint must therefore
         * draw at the base — the camera with that offset taken back out — or the offset is
         * applied twice: once here, once by the transform.
         *
         * It was applied twice. `paint()` positioned every node from `camera.x`, which the drag
         * had already moved, and the transform added the same delta again; so the graph ran
         * ahead of the pointer while dragging, and clearing the transform on release removed
         * exactly that delta in one step. That step is the rebound the user met — not a late
         * repaint, a double count being corrected.
         *
         * On release `panRenderX`/`panRenderY` return to zero in the same tick the transform is
         * cleared, so the drawn position is continuous across the release instead of jumping by
         * the offset once the base stops being subtracted.
         */
        function screenOf(node) {
          const baseX = camera.x - panRenderX;
          const baseY = camera.y - panRenderY;
          return { x: baseX + node.x * camera.scale, y: baseY + node.y * camera.scale };
        }

        // --- paint
        function paint() {
          const data = focus ? overviewFocus(graph, focus, modeRef.current) : null;
          const stageRect = stage.getBoundingClientRect();
          if (!cameraInitialised && stageRect.width > 0) {
            camera.x = stageRect.width / 2;
            camera.y = stageRect.height / 2;
            cameraInitialised = true;
          }
          if (data && !panActive && !manualCamera) {
            const focused = nodeById.get(focus);
            if (focused) {
              const point = screenOf(focused);
              camera.x += (stageRect.width / 2 - point.x) * OVERVIEW.CENTER_STEP;
              camera.y += (stageRect.height / 2 - point.y) * OVERVIEW.CENTER_STEP;
            }
          }
          const dots = camera.scale < OVERVIEW.DOT_SCALE;
          stage.classList.toggle('zoom-dots', dots);

          for (const node of graph.nodes) {
            const el = nodeEls.get(node.id);
            if (!el) continue;
            const point = screenOf(node);
            el.style.left = `${point.x.toFixed(1)}px`;
            el.style.top = `${point.y.toFixed(1)}px`;
            el.classList.toggle('focus', focus === node.id);
            el.classList.toggle('dim', Boolean(data) && !data.nodeIds.has(node.id));
          }

          for (let index = 0; index < graph.edges.length; index += 1) {
            const [from, to, kind] = graph.edges[index];
            const a = nodeById.get(from);
            const b = nodeById.get(to);
            const pair = edgePaths[index];
            if (!a || !b || !pair) continue;
            const pa = screenOf(a);
            const pb = screenOf(b);
            const d = `M ${pa.x.toFixed(1)} ${pa.y.toFixed(1)} L ${pb.x.toFixed(1)} ${pb.y.toFixed(1)}`;
            let cls = 'ml-edge';
            if (data) {
              if (data.edgeIdxs.has(index)) {
                cls += ' hot';
                if (data.parents.has(index)) cls += ' parent';
                if (data.children.has(index)) cls += ' child';
              } else cls += ' dim';
            }
            // Nothing tracked: every link stays the plain white base. Colouring by
            // the edge's own kind here is what made the whole graph green.
            pair.base.setAttribute('class', cls);
            pair.base.setAttribute('d', d);
            if (data && data.edgeIdxs.has(index)) {
              pair.flow.style.display = '';
              pair.flow.setAttribute('class', `ml-flow${data.parents.has(index) ? ' parent' : ''}${data.children.has(index) ? ' child' : ''}`);
              pair.flow.setAttribute('d', d);
            } else {
              pair.flow.style.display = 'none';
            }
          }
        }

        // --- the one frame scheduler
        //
        // The layout is time-driven and never converges: ambient drift keeps the
        // graph visibly alive, so the loop steps and paints on its interval for as
        // long as the stage is mounted. Physics is suspended while the user drags —
        // the graph pauses under the hand — but the drag's own paint still runs so
        // the camera transform lands. A hidden document does no work at all and
        // picks straight back up when it is visible again.
        function frame(timestamp) {
          if (!running) {
            frameRunning = false;
            return;
          }
          if (!document.hidden) {
            const budget = panActive ? 0 : OVERVIEW.FRAME_INTERVAL_MS;
            if (budget === 0 || timestamp - lastFrame >= budget) {
              lastFrame = timestamp;
              if (!panActive) step(timestamp);
              paint();
            }
          }
          requestAnimationFrame(frame);
        }

        /** Start the loop if it is idle, and force the next frame to run immediately. */
        function requestFrame() {
          if (!running) return;
          lastFrame = 0;
          if (!frameRunning) {
            frameRunning = true;
            requestAnimationFrame(frame);
          }
        }

        // --- camera: pan, zoom
        let drag = null;
        let panRenderX = 0;
        let panRenderY = 0;
        function onPointerDown(event) {
          if (event.target.closest('.ml-ovnode') || event.target.closest('.ml-oactions')) return;
          drag = { px: event.clientX, py: event.clientY, x: camera.x, y: camera.y };
          panActive = true;
          manualCamera = true;
          panRenderX = 0;
          panRenderY = 0;
          stage.setPointerCapture?.(event.pointerId);
        }
        function onPointerMove(event) {
          if (!drag) return;
          camera.x = drag.x + (event.clientX - drag.px);
          camera.y = drag.y + (event.clientY - drag.py);
          panRenderX = camera.x - drag.x;
          panRenderY = camera.y - drag.y;
          // The drag's own transform is applied synchronously so it never lags.
          const transform = `translate3d(${panRenderX}px, ${panRenderY}px, 0)`;
          svg.style.transform = transform;
          layer.style.transform = transform;
          requestFrame();
        }
        function endPan() {
          drag = null;
          panActive = false;
          svg.style.transform = '';
          layer.style.transform = '';
          // Zeroed in the SAME tick as the transform is cleared, and this is the whole reason
          // the release is continuous. `screenOf` draws at `camera - panRender`, and the
          // transform adds `panRender` back; while both are live the drawn position is
          // `camera`, which is what it becomes again once both are gone. Clearing only the
          // transform, and leaving the offset for a later frame, would jump the graph by the
          // offset for exactly that frame — the same rebound, moved from the drag to the gap
          // after it.
          panRenderX = 0;
          panRenderY = 0;
          requestFrame();
        }
        function onWheel(event) {
          event.preventDefault();
          const rect = stage.getBoundingClientRect();
          const previous = camera.scale;
          // 0.0022, not the 0.0009 this started at: at 0.0009 one notch of a typical wheel
          // (deltaY 100) moved the scale by exp(-0.09), about 8.6%, so reaching any useful
          // zoom took a dozen or more scrolls. 0.0022 is about 20% per notch — a step you can
          // see, while the range below still spans five orders of magnitude in a few flicks.
          const next = Math.min(10000, Math.max(0.0001, previous * Math.exp(-event.deltaY * 0.0022)));
          const clientX = event.clientX - rect.left;
          const clientY = event.clientY - rect.top;
          camera.x = clientX - (clientX - camera.x) * (next / previous);
          camera.y = clientY - (clientY - camera.y) * (next / previous);
          camera.scale = next;
          manualCamera = true;
          setScaleLabel(Math.round(next * 100));
          requestFrame();
        }

        stage.addEventListener('pointerdown', onPointerDown);
        stage.addEventListener('pointermove', onPointerMove);
        // Separate from onPointerMove, which is for panning and returns early when no drag is
        // in progress. The tooltip needs the position on every move, dragging or not, and a
        // `mouseenter` on a node fires only after the pointer has already travelled there.
        stage.addEventListener('pointermove', (event) => {
          const rect = stage.getBoundingClientRect();
          pointer.x = event.clientX - rect.left;
          pointer.y = event.clientY - rect.top;
        });
        stage.addEventListener('pointerup', endPan);
        stage.addEventListener('pointercancel', endPan);
        stage.addEventListener('lostpointercapture', endPan);
        stage.addEventListener('wheel', onWheel, { passive: false });
        const onVisibility = () => {
          if (!document.hidden) requestFrame();
        };
        document.addEventListener('visibilitychange', onVisibility);

        apiRef.current = {
          focus: (id) => {
            focus = id;
            manualCamera = false;
            requestFrame();
          },
          reset: () => {
            const rect = stage.getBoundingClientRect();
            camera.x = rect.width / 2;
            camera.y = rect.height / 2;
            camera.scale = CAMERA_DEFAULT;
            manualCamera = false;
            setScaleLabel(Math.round(CAMERA_DEFAULT * 100));
            requestFrame();
          },
          clear: () => {
            focus = '';
            manualCamera = true;
            requestFrame();
          },
          /** Repaint without touching the graph, the camera or the tracking. */
          repaint: () => requestFrame(),
        };
        requestFrame();

        return () => {
          running = false;
          frameRunning = false;
          stage.removeEventListener('pointerdown', onPointerDown);
          stage.removeEventListener('pointermove', onPointerMove);
          stage.removeEventListener('pointerup', endPan);
          stage.removeEventListener('pointercancel', endPan);
          stage.removeEventListener('lostpointercapture', endPan);
          stage.removeEventListener('wheel', onWheel);
          document.removeEventListener('visibilitychange', onVisibility);
          svg.replaceChildren();
          layer.replaceChildren();
        };
      }, [graphData]);

      // A mode change repaints the existing engine so the new highlight lands on
      // the node that is already tracked; it never rebuilds.
      React.useEffect(() => {
        apiRef.current?.repaint();
      }, [mode]);

      // A selection made elsewhere (search, detail view) drives the overview focus.
      React.useEffect(() => {
        const id = selectionToNodeId(selection);
        if (!id) return;
        setFocusId(id);
        apiRef.current?.focus(id);
      }, [selection]);

      const locale = useLocale();
      const focusName = focusId ? focusId.replace(/^(tag|component):/, '') : '';
      const focusLabel = focusName ? tr(`选中：${focusName}`, `Selected: ${focusName}`, locale) : tr('未选中', 'None selected', locale);

      return h(
        'div',
        { className: 'ml-stage', ref: stageRef },
        h('style', null, OVERVIEW_CSS),
        h('svg', { className: 'ml-stage-svg', ref: svgRef, role: 'img', 'aria-label': 'Memory Lab overview' }),
        h('div', { className: 'ml-nodes', ref: nodeLayerRef }),
        h(
          'div',
          { className: 'ml-ohead' },
          h(
            'div',
            { className: 'ml-ochip' },
            tr(
              `记忆 Tag 图谱 · ${graphData.tagCount} 标签 · ${graphData.componentCount} 记忆组件 · ${focusLabel}`,
              `Memory Tag Graph · ${graphData.tagCount} tags · ${graphData.componentCount} components · ${focusLabel}`,
              locale,
            ),
          ),
          h(
            'div',
            { className: 'ml-oactions' },
            h(ModeMenu, { value: mode, onChange: setMode }),
            h('span', { className: 'ml-ochip' }, `${scaleLabel}%`),
            h('button', { className: 'ml-btn', type: 'button', onClick: () => apiRef.current?.clear() }, tr('取消', 'Clear', locale)),
            h(
              'button',
              {
                className: 'ml-btn',
                type: 'button',
                title: tr('把总览相机移回中心与默认缩放；不动任何记忆数据', 'Center the overview camera at default zoom without changing any memory data', locale),
                onClick: () => apiRef.current?.reset(),
              },
              tr('视图归位', 'Reset View', locale),
            ),
          ),
        ),
        h(
          'div',
          { className: 'ml-tip', ref: tipRef },
          h('div', { className: 'ml-tip-name' }),
          h('div', { className: 'ml-tip-type' }),
        ),
      );
    }

    /* --------------------------------------------------------------- detail view */

    function DetailView({ state, selection, onSelect }) {
      const locale = useLocale();
      const tags = state.tags;
      const components = state.components;
      const names = tagNames(tags);
      /**
       * The selected tag SURVIVES a component click.
       *
       * `selection` for a component carries the tag it was opened from, because clicking a
       * component is a move WITHIN a tag, not out of it. This used to read only
       * `selection.kind === 'tag'`, so the moment a component was clicked the tag was
       * forgotten and the expression fell through to `names[0]` — the alphabetically first
       * tag in the store. Two symptoms followed, and the user met both: the selected tag
       * jumped to whichever tag sorts first (`#4维流形`, because `#4` sorts before `#A`), and
       * the list narrowed to the single component that had been clicked, so its siblings
       * disappeared. One cause.
       *
       * `names[0]` answers ONE question — "nothing has been chosen yet, so which tag does
       * the view open on" — and it is only honest for that one. It is not an answer to
       * "which tag was I in", and it must never stand in for a selection that was actually
       * made: a selection that cannot be resolved has to render as nothing, not as the
       * first tag in the store. So an explicit selection resolves to its own tag or to no
       * tag at all, and the default is reached only when there is no selection.
       *
       * A component opened from somewhere with no tag — search results, or a graph node that
       * is not under the current tag — carries no tag and gets none invented for it: the
       * column narrows to that component (see `listed`), which is the only list it is
       * demonstrably a member of.
       */
      const selectedTag =
        (selection?.tag && tags[selection.tag] ? selection.tag : '') ||
        (selection?.kind === 'tag' && tags[selection.tag] ? selection.tag : '') ||
        (selection ? '' : names[0] || '');
      const node = tagOf(tags, selectedTag);
      const parents = node.parents;
      const children = node.children;
      const roots = rootTags(tags);
      const parentColumn = parents.length ? parents : roots;
      /**
       * The COMPONENTS column is the selected tag's OWN member list, resolved
       * through the store's own index — `tags[selectedTag].components` — which is
       * the same list the tag button beside it counts. Nothing else is allowed in.
       *
       * It used to be `components.filter((entry) => entry.tags.includes(selectedTag))`.
       * A component's `tags` is not a statement about this tag: the store puts a
       * component in every tag of every one of its `tagPaths`, so a component whose
       * path only passes THROUGH the selected tag carries it in `tags` as well. The
       * column therefore filled up with components that belong to the tag's
       * DESCENDANTS, which is not what the column is named.
       *
       * Resolving through the member list is also what makes the column honest about
       * its own heading: the COUNT on the tag button and the ROWS under the title are
       * now the same list, so a heading can never disagree with what is under it.
       */
      const members = (name) => {
        const owner = tagOf(tags, name);
        const slugs = new Set(owner.components);
        return components.filter((entry) => slugs.has(entry.slug));
      };
      /**
       * A component click keeps its siblings on screen.
       *
       * This used to narrow to the clicked component alone, so the column emptied down to one
       * row the moment anything was opened — the second half of the same defect the tag
       * fallback caused. A component is something you opened FROM a tag, so the column stays
       * that tag's member list and the opened component is rendered as the selected row inside
       * it. Only when there is no tag to belong to — a search hit, a node outside the current
       * tag — does the column fall back to the single component, because then there is no
       * larger list it is a member of.
       */
      const picked =
        selection?.kind === 'component' && selection.slug
          ? components.filter((entry) => entry.slug === selection.slug)
          : null;
      const listed =
        selectedTag
          ? members(selectedTag)
          : picked || components;
      /**
       * The preview follows the SAME list — and there is no fallback past it.
       *
       * It used to end `|| components[0]`: an empty list silently previewed the first
       * component in the whole store, a stranger's body rendered under a tag it has
       * nothing to do with. That is the defect as the user met it.
       *
       * `listed[0] || null` is not the same chain with one link removed, because `listed`
       * can no longer be empty while a component exists to show. `listed` is either the
       * selected tag's member list or the picked component: the first is non-empty
       * whenever the tag exists, and a selection that resolves to no tag is a component
       * selection, which `picked` has already caught. So the only way to reach a null here
       * is a selection with genuinely nothing under it, and that renders as nothing and
       * says so — measured, not assumed: with the old `components[0]` link restored the
       * rendered page is byte-identical for all eight selection shapes, which is why the
       * plant is inert and why this line does not need defending against it.
       */
      const selected = picked ? picked[0] || null : listed[0] || null;
      const content = selected ? state.contents[selected.slug] || '' : '';

      function TagButton({ name, selected: isSelected }) {
        const value = tagOf(tags, name);
        return h(
          'button',
          {
            type: 'button',
            className: `ml-node${isSelected ? ' selected' : ''}`,
            onClick: () => onSelect({ kind: 'tag', tag: name }),
          },
          h('span', null, name),
          h('span', { className: 'ml-node-count' }, `${value.components.length}`),
        );
      }

      return h(
        'div',
        { style: { display: 'flex', flex: 1, minHeight: 0, minWidth: 0 } },
        h(
          'div',
          { className: 'ml-graph' },
          h(
            'div',
            { className: 'ml-col' },
            h('div', { className: 'ml-col-title' }, parents.length ? tr('父标签', 'Parent tags', locale) : tr('根标签', 'Root tags', locale)),
            parentColumn.length === 0 ? h('div', { className: 'ml-empty' }, tr('暂无父标签', 'No parent tags', locale)) : null,
            parentColumn.map((name) =>
              h(TagButton, { key: `p-${name}`, name, selected: !parents.length && name === selectedTag }),
            ),
          ),
          h(
            'div',
            { className: 'ml-col ml-center' },
            h('div', { className: 'ml-col-title' }, tr('当前标签', 'Selected tag', locale)),
            selectedTag ? h(TagButton, { name: selectedTag, selected: true }) : h('div', { className: 'ml-empty' }, tr('暂无标签', 'No tags yet', locale)),
          ),
          h(
            'div',
            { className: 'ml-col' },
            h('div', { className: 'ml-col-title' }, tr('子标签', 'Child tags', locale)),
            children.length === 0 ? h('div', { className: 'ml-empty' }, tr('暂无子标签', 'No child tags', locale)) : null,
            children.map((name) => h(TagButton, { key: `c-${name}`, name, selected: false })),
            h('div', { className: 'ml-col-title', style: { marginTop: 10 } }, tr('组件', 'Components', locale)),
            listed.length === 0 ? h('div', { className: 'ml-empty' }, tr('该标签下暂无组件', 'No components in this tag', locale)) : null,
            listed.map((entry) =>
              h(
                'button',
                {
                  key: entry.slug,
                  type: 'button',
                  className: `ml-node${selected && selected.slug === entry.slug ? ' selected' : ''}`,
                  // Carries the tag it is being opened FROM, so the view stays in that tag
                  // instead of falling back to the alphabetically first one.
                  onClick: () => onSelect({ kind: 'component', slug: entry.slug, tag: selectedTag }),
                },
                h('span', null, String(entry.name || entry.slug)),
                h('span', { className: 'ml-node-count' }, `rev ${entry.revision ?? 1}`),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'ml-preview' },
          h(
            'div',
            { className: 'ml-preview-head' },
            h('div', { className: 'ml-preview-title' }, selected ? String(selected.name || selected.slug) : tr('未选择组件', 'No component selected', locale)),
            h(
              'div',
              { className: 'ml-preview-desc' },
              selected
                ? String(selected.description || '') || `${String(selected.kind || 'file')} · ${String(selected.bytes ?? 0)} bytes`
                : tr('选择一个组件以阅读其 Markdown 内容。', 'Select a component to read its Markdown.', locale),
            ),
            selected
              ? h(
                  'div',
                  { className: 'ml-preview-tags' },
                  (selected.tags || []).map((tag) => h('span', { className: 'ml-tag', key: tag }, tag)),
                )
              : null,
          ),
          h('div', { className: 'ml-preview-body' }, h(PreviewBody, { text: content })),
        ),
      );
    }

    /* ------------------------------------------------------------ search results */

    function SearchBox({ state, onSelect }) {
      const locale = useLocale();
      const [query, setQuery] = React.useState('');
      const [open, setOpen] = React.useState(false);
      const value = query.trim().toLowerCase();
      const tagHits = value ? tagNames(state.tags).filter((name) => name.toLowerCase().includes(value)).slice(0, 12) : [];
      const componentHits = value
        ? state.components
            .filter((entry) =>
              `${entry.name || ''} ${entry.slug || ''} ${entry.description || ''} ${(entry.tags || []).join(' ')}`
                .toLowerCase()
                .includes(value),
            )
            .slice(0, 12)
        : [];
      const total = tagHits.length + componentHits.length;

      return h(
        'div',
        { className: 'ml-search' },
        h('input', {
          value: query,
          placeholder: tr('搜索标签或记忆组件…', 'Search tags or components...', locale),
          'aria-label': 'Search Memory Lab',
          onFocus: () => setOpen(true),
          onBlur: () => setTimeout(() => setOpen(false), 120),
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Escape') setQuery('');
            if (event.key === 'Enter' && total > 0) {
              const hit = componentHits[0];
              const first = tagHits[0]
                ? { kind: 'tag', tag: tagHits[0] }
                : {
                    kind: 'component',
                    slug: hit.slug,
                    ...(Array.isArray(hit.tags) && hit.tags[0] ? { tag: hit.tags[0] } : {}),
                  };
              onSelect(first);
              setOpen(false);
            }
          },
        }),
        open && value && total > 0
          ? h(
              'div',
              { className: 'ml-results' },
              tagHits.map((name) =>
                h(
                  'button',
                  {
                    key: `t-${name}`,
                    type: 'button',
                    className: 'ml-result',
                    onMouseDown: () => {
                      onSelect({ kind: 'tag', tag: name });
                      setOpen(false);
                    },
                  },
                  name,
                  h('span', { className: 'ml-result-kind' }, `tag · ${tagOf(state.tags, name).components.length}`),
                ),
              ),
              componentHits.map((entry) =>
                h(
                  'button',
                  {
                    key: `c-${entry.slug}`,
                    type: 'button',
                    className: 'ml-result',
                    onMouseDown: () => {
                      // A search hit arrives with no tag context — you searched the whole
                      // store — so it carries the component's OWN first tag. That is a real
                      // tag the component is a member of, so the detail view opens on a list
                      // it belongs to rather than on the alphabetically first tag in the
                      // store, which is what an absent tag used to produce.
                      onSelect({
                        kind: 'component',
                        slug: entry.slug,
                        ...(Array.isArray(entry.tags) && entry.tags[0] ? { tag: entry.tags[0] } : {}),
                      });
                      setOpen(false);
                    },
                  },
                  String(entry.name || entry.slug),
                  h('span', { className: 'ml-result-kind' }, 'component'),
                ),
              ),
            )
          : null,
      );
    }

    /* ------------------------------------------------- the panel, and the two halves */

    /**
     * The MemoryLab window: the graph, the two actions, and one status line.
     *
     * 重建索引 is ONE action in two halves and the panel says which of them happened. The Host
     * half runs the deterministic rebuild first and then submits the judgement to the agent core;
     * this half asks for that action over the component's own snapshot route, shows that it is
     * running, and renders what came back — the two halves from the two fields the answer carries
     * (`result` for the rebuild, `judgement` for the run), never blurred into one sentence.
     *
     * That is the whole of this page's part in a judgement, and it is deliberate: the ask, the run
     * and the timeout all belong to the Host half, which has the tool context this page does not.
     * An earlier revision offered the prompt here for a person to copy. It was removed because it
     * was never asked for and because it is false the moment the button runs the Agent — pressing
     * the button runs the judgement, so there is nothing left to copy.
     *
     * The footer is DATA: how much is in the index, which graph version, when the snapshot was
     * taken, the outcome of each half that was asked for, and any error that actually happened. It
     * used to end with an explanation of what the rebuild does and who does the judging —
     * "重建索引只做确定性重建；三类判定由 Agent 经工具完成：先读证据，再决定，再应用". That is
     * narration, not status: nobody asked for it, and it is false now that the button drives the
     * run. A status bar reports; it does not explain itself. */
    /*
     * The short-memory list is presented NEWEST FIRST.
     *
     * It used to be appended in creation order, so the row a reader actually opens this panel
     * for - what was just recorded - sat at the bottom behind a scroll, and every fresh entry
     * pushed the visible ones down. The transport order is not the presentation order, so this
     * sorts rather than reverses: the API keeps answering oldest-first because the NewMate run
     * reads the same rows as a chronological history, and a reverse() here would silently
     * inherit whatever order that endpoint happens to have.
     */
    const shortNewestFirst = (items) => (items || []).slice().sort((a, b) => {
      const at = Date.parse(a?.createdAt);
      const bt = Date.parse(b?.createdAt);
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
      return (Number(b?.seq) || 0) - (Number(a?.seq) || 0);
    });
    function ShortMemoryView() {
      const locale = useLocale();
      const [data,setData]=React.useState({items:[],path:'',loading:true,error:''});
      const [,setClock]=React.useState(0);
      React.useEffect(()=>{let disposed=false;
        fetch('/newmark-memorylab/short-memory',{cache:'no-store'}).then(async response=>{const value=await response.json();if(!response.ok||!value.ok)throw Error(value.error||tr('读取短期记忆失败','Failed to read short-term memory'));if(!disposed)setData({...value,loading:false,error:''});}).catch(e=>{if(!disposed)setData({items:[],path:'',loading:false,error:e.message});});
        const timer=setInterval(()=>{if(!disposed)setClock(n=>n+1);},60000);return()=>{disposed=true;clearInterval(timer);};
      },[]);
      const dateFmt = locale === 'en' ? { hour12: false } : { hour12: false, timeZone: 'Asia/Shanghai' };
      const dateTag = locale === 'en' ? 'en-US' : 'zh-CN';
      return h('section',{className:'ml-short-memory',style:{padding:24,width:'100%',overflowY:'auto'}},
        h('h3',null,tr('短期记忆','Short-term Memory',locale)),h('p',null,tr('建议每条 100 token 内 · 默认 7 天过期 · 过期项目保留并灰显 · 最新在最上','Recommended <= 100 tokens each · Expires in 7 days by default · Expired entries retained & dimmed · Newest first',locale)),
        data.loading?h('p',null,tr('载入中…','Loading...',locale)):data.error?h('p',{role:'alert'},data.error):!data.items.length?h('p',null,tr('暂无短期记忆','No short-term memories yet',locale)):h('ol',null,...shortNewestFirst(data.items).map(item=>{const expired=Date.parse(item.expiresAt)<=Date.now();return h('li',{key:item.seq,'data-expired':expired,style:{padding:'12px 0',whiteSpace:'pre-wrap',color:expired?'var(--dsw-alias-label-tertiary)':'var(--dsw-alias-label-primary)',opacity:expired?0.55:1}},h('div',null,`#${item.seq} · ${new Date(item.createdAt).toLocaleString(dateTag,dateFmt)} · ${expired?tr('已过期','Expired',locale):tr('有效','Active',locale)} · ${tr('到期','Expires',locale)} ${new Date(item.expiresAt).toLocaleString(dateTag,dateFmt)}`),h('p',null,item.content));})),
        data.path&&h('p',{className:'ml-preview-desc'},tr(`完整文件：${data.path}`,`File: ${data.path}`,locale)));
    }
    function MemoryLabPanel() {
      const locale = useLocale();
      const state = useMemoryLab();
      const [view, setView] = React.useState('overview');
      const [selection, setSelection] = React.useState(null);

      // ONE snapshot, on open. Every later interaction reads it.
      React.useEffect(() => {
        loadVisualization({ reason: 'open', source: 'host' });
      }, []);

      const tagCount = tagNames(state.tags).length;
      const componentCount = state.components.length;
      /* The judgement clause, taken from the Host half's own `label` — the page renders the
       * outcome and never words it. While the request is in flight there is no outcome yet, so the
       * clause says that instead of showing the previous one. It is appended to whatever the rest
       * of the line says, because a rebuild puts the panel in its loading phase for as long as the
       * run takes: a clause that only existed on the ready branch would be invisible for exactly
       * the minutes it exists for. */
      const judgementClause = state.reindexing
        ? tr('· 正在重建并运行判定…', '· Rebuilding and running judgement...', locale)
        : state.judgement && typeof state.judgement.label === 'string' && state.judgement.label
          ? tr(`· 判定${state.judgement.label}`, `· Judgement: ${state.judgement.label}`, locale)
          : '';
      const storeLine =
        state.phase === 'ready'
          ? tr(
              `${tagCount} 标签 · ${componentCount} 组件 · ${state.relationshipVersion.slice(0, 12)} · 快照生成于 ${formatTime(Date.parse(state.generatedAt) || state.loadedAt)}${state.reindexError ? ` · 重建告警：${state.reindexError}` : ''}${state.refreshError ? ` · 重新读取失败：${state.refreshError}` : ''}`,
              `${tagCount} tags · ${componentCount} components · ${state.relationshipVersion.slice(0, 12)} · Snapshot at ${formatTime(Date.parse(state.generatedAt) || state.loadedAt)}${state.reindexError ? ` · Rebuild warning: ${state.reindexError}` : ''}${state.refreshError ? ` · Reload failed: ${state.refreshError}` : ''}`,
              locale,
            )
          : state.phase === 'loading'
            ? tr('正在载入 Memory Lab…', 'Loading Memory Lab...', locale)
            : tr(`Host 半侧未提供快照：${state.error}`, `Host half provided no snapshot: ${state.error}`, locale);
      const status = `${storeLine}${judgementClause ? ` ${judgementClause}` : ''}`;

      return h(
        'div',
        { className: `ml-root${state.reindexing ? ' ml-busy' : ''}`, 'aria-busy': state.reindexing ? 'true' : 'false' },
        h('style', null, CSS),
        // The rebuild light bar: one element, one continuous sweep, masked down to a 2 px ring.
        // It was four spans when it was four dashes; a single sweep has no corners to seam at,
        // which is the whole reason the dashes read wrong. It is this panel's progress state and
        // NOT the takeover stroke — see the stylesheet comment for why that distinction matters
        // to the gate that asserts the page draws no takeover surface.
        h('div', { className: 'ml-lap', 'aria-hidden': 'true' }),
        h(
          'div',
          { className: 'ml-topbar' },
          h(
            'div',
            { className: 'ml-tabs', role: 'tablist' },
            h(
              'button',
              { type: 'button', className: `ml-tab${view === 'overview' ? ' active' : ''}`, onClick: () => setView('overview') },
              tr('总览', 'Overview', locale),
            ),
            h(
              'button',
              { type: 'button', className: `ml-tab${view === 'detail' ? ' active' : ''}`, onClick: () => setView('detail') },
              tr('详细', 'Detail', locale),
            ),
            h('button',{type:'button',className:`ml-tab${view==='short'?' active':''}`,onClick:()=>setView('short')},tr('短期', 'Short-term', locale)),
          ),
          h(SearchBox, { state, onSelect: (next) => { setSelection(next); setView('detail'); } }),
          h('div', { className: 'ml-spacer' }),
          h(
            'button',
            {
              type: 'button',
              className: 'ml-btn',
              disabled: state.phase === 'loading',
              title: tr('重新读取 Host 半侧的记忆存储并刷新本面板（不重载外壳）', 'Re-read the Host memory store and refresh this panel without reloading the shell', locale),
              onClick: () => loadVisualization({ reason: 'reset', source: 'host' }),
            },
            tr('重置', 'Reset', locale),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'ml-btn',
              disabled: !!state.reindexing,
              onClick: reindex,
              /* The tooltip names the ACTION and stops there.
               *
               * It used to spell out what the judgement asks — the judgement classes, in the
               * prompt's own words — and that is the built-in prompt leaking into a hover
               * tooltip. A user hovering a button wants to know what the button does; the ask
               * itself belongs to whoever receives it, and paraphrasing it here also meant the
               * tooltip could drift from the prompt it was paraphrasing. The count is not named
               * either, for the same reason: it is a fact about the prompt, not about the
               * button. */
              title: tr('重建索引：先做确定性重建，再由 Agent 判定一次。不重载外壳。', 'Reindex: run deterministic rebuild first, then one Agent judgement pass. Does not reload the shell.', locale),
            },
            state.reindexing ? tr('重建并判定中…', 'Reindexing & Judging...', locale) : tr('重建索引', 'Reindex', locale),
          ),
        ),
        view !== 'short' && state.phase === 'ready' && componentCount === 0 && tagCount === 0
          ? h(
              'div',
              { className: 'ml-body' },
              h(
                'div',
                { style: { padding: 24, maxWidth: 560 } },
                h('div', { className: 'ml-preview-title' }, tr('Memory Lab 已就绪，尚无记忆组件', 'Memory Lab is ready; no memory components yet', locale)),
                h(
                  'div',
                  { className: 'ml-preview-desc', style: { marginTop: 8 } },
                  tr(
                    '当前还没有任何记忆组件。模型可通过 memory_lab_update 写入第一条持久记忆；写入完成并重建索引后，这里会显示标签图谱与组件内容。',
                    'There are no memory components yet. The model can write the first persistent memory via memory_lab_update; once written and reindexed, the tag graph and component content will appear here.',
                    locale,
                  ),
                ),
              ),
            )
          : h(
              'div',
              { className: 'ml-body' },
              view === 'short' ? h(ShortMemoryView) : state.phase === 'ready'
                ? view === 'overview'
                  ? h(OverviewView, {
                      state,
                      selection,
                      onFocus: (next) => setSelection(next),
                      onActivate: (next) => {
                        setSelection(next);
                        setView('detail');
                      },
                    })
                  : h(DetailView, { state, selection, onSelect: setSelection })
                : h(
                    'div',
                    { style: { padding: 24 } },
                    h('div', { className: 'ml-preview-desc' }, status),
                  ),
            ),
        h(
          'div',
          {
            className: 'ml-status',
            'data-state': state.phase,
            // Which half of the last rebuild this line is reporting, as a value rather than a
            // sentence: `''` when no judgement was asked for, else the Host half's own status.
            'data-ml-judgement': state.reindexing ? 'running' : state.judgement ? String(state.judgement.status || '') : '',
          },
          h('span', { className: 'ml-dot' }),
          status,
        ),
      );
    }

    /**
     * The left-column button artwork: Newmark's own MemoryLab icon.
     *
     * Newmark draws this entry with `lucide-sprite.svg#brain` at 24 units with
     * 2-unit strokes, so the plugin carries the same Lucide `brain` geometry
     * verbatim rather than approximating it with a hand-drawn glyph. The sidebar
     * owns the geometry; this owns the mark.
     */
    function MemoryLabIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
          style: { display: 'block' },
        },
        // Verbatim from Newmark's lucide-sprite.svg#brain, in source order.
        h('path', { d: 'M12 18V5' }),
        h('path', { d: 'M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4' }),
        h('path', { d: 'M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5' }),
        h('path', { d: 'M17.997 5.125a4 4 0 0 1 2.526 5.77' }),
        h('path', { d: 'M18 18a4 4 0 0 0 2-7.464' }),
        h('path', { d: 'M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517' }),
        h('path', { d: 'M6 18a4 4 0 0 1-2-7.464' }),
        h('path', { d: 'M6.003 5.125a4 4 0 0 0-2.526 5.77' }),
      );
    }


    /* ------------------------------------------------------------------- plugin */

    return {
      // `slots` and nothing else. The shell's plugin page declares
      // `["remote", "remote.settings"]` because it calls Remote methods; this half does
      // not, so it must not declare a remote namespace.
      //
      // It once declared `['slots', 'remote', 'remote.pluginManager']`, for a preset switch
      // that went through `pluginManager.setPluginEnabled`. That call could not reach the row
      // — `listPlugins()` inventories the profile's INSTALLED packages and
      // `@deepseek-ai/dsh-agent-preset` lives in the DSH installation, so it answered
      // `preset row not listed` — and the namespace was already unnecessary when the switch
      // moved onto this bundle's own route. The switch is gone now; nothing here resolves a
      // remote service at all.
      inject: ['slots'],
      apply(ctx) {
        let localeServiceBound = false;
        const bindLocaleService = svc => {
          if (!svc || localeServiceBound) return () => {};
          localeServiceBound = true;
          const read = () => {
            try {
              const snap = typeof svc.getLocale === 'function' ? svc.getLocale() : typeof svc.getSnapshot === 'function' ? svc.getSnapshot() : null;
              if (snap?.active) setActiveLocale(snap.active);
            } catch {}
          };
          read();
          const off = typeof svc.subscribe === 'function' ? svc.subscribe(read) : () => {};
          return () => { localeServiceBound = false; try { off?.(); } catch {} };
        };
        const immediateLocale = ctx.get?.('locale') || ctx.locale;
        if (immediateLocale) {
          const disposeImmediate = bindLocaleService(immediateLocale);
          ctx.effect?.(() => disposeImmediate, 'newmark-core-locale-immediate');
        }
        if (typeof ctx.on === 'function') {
          ctx.effect?.(() => ctx.on('locale/change', snap => {
            if (snap?.active) setActiveLocale(snap.active);
          }), 'newmark-core-locale-event');
        }
        // Keep the optional management and locale dependencies off MemoryLab's own activation path.
        let coreUpdateManager = null;
        if (typeof ctx.plugin === 'function') {
          ctx.plugin({
            name: 'newmark-core-update-client',
            inject: ['remote', 'remote:pluginManager'],
            apply(child) {
              coreUpdateManager = child?.remote?.pluginManager ?? null;
              child?.effect?.(() => () => { coreUpdateManager = null; }, 'newmark-core-update-manager');
            },
          });
          ctx.plugin({
            name: 'newmark-core-locale-client',
            inject: ['locale'],
            apply(child) {
              const svc = child?.locale || child?.get?.('locale');
              if (!svc) return;
              const dispose = bindLocaleService(svc);
              if (typeof child.effect === 'function') child.effect(() => dispose, 'newmark-core-locale-sub');
            },
          });
        }
        ctx.effect(() => {
          if (typeof MutationObserver !== 'function' || !document?.body?.appendChild) return () => {};
          let disposed = false, lastSent = '';
          const pushLocale = () => {
            if (disposed) return;
            const current = getLocale();
            if (current === lastSent) return;
            lastSent = current;
            fetch('/newmark-newmate', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' },
              body: JSON.stringify({ action: 'locale', locale: current }),
            }).catch(() => {});
          };
          pushLocale();
          const off = subscribeLocale(pushLocale);
          return () => { disposed = true; off(); };
        }, 'newmark-core-locale-host-sync');
        ctx.effect(() => {
          if(typeof document==='undefined' || typeof document.createElement!=='function' || (window.__NEWMARK_CORE__?.platform||document.documentElement?.getAttribute?.('data-platform'))!=='win32') return ()=>{};
          let disposed=false, stop=()=>{}, activeToken='', polling=false;
          const connect=async(initial)=>{
            if(disposed||polling) return;polling=true;
            try {
              let connection=initial;
              if(!connection){
                const response=await fetch('/newmark-computeruse/menu-theme',{credentials:'same-origin'});
                if(!response.ok){stop();stop=()=>{};activeToken='';return;}
                connection=await response.json();
              }
              if(disposed||connection.token===activeToken)return;
              const module=await import(connection.client);if(disposed)return;
              stop();stop=module.startDshMenuThemeBridge({React,createRoot:require('react-dom/client').createRoot,
                Menu:require('@deepseek-ai/dsh-client-ui-primitives').Menu,connection,renderSlider:NewMatePetMenuControl,getLocale,subscribeLocale,sliderCss:NEWMATE_SLIDER_CSS+'.newmate-pet-action:hover,.newmate-pet-action:focus-visible{background:var(--dsw-alias-interactive-bg-hover)!important;outline:0;}'});activeToken=connection.token;
            } catch(error) { if(!disposed) console.warn('NewMate menu bridge:',error.message); }
            finally {polling=false;}
          };
          // Give the DSH shell its first paint before mounting the hidden menu.
          // The injected connection is already authenticated by the served page.
          const initial=window.__NEWMARK_COMPUTERUSE__?.menuTheme;
          const idle=typeof window.requestIdleCallback==='function'
            ? window.requestIdleCallback(()=>connect(initial),{timeout:1500})
            : setTimeout(()=>connect(initial),250);
          const timer=setInterval(()=>connect(),5000);
          return ()=>{disposed=true;clearInterval(timer);if(typeof window.cancelIdleCallback==='function')window.cancelIdleCallback(idle);else clearTimeout(idle);stop();};
        }, 'newmate-dsh-menu-theme');
        // The two component switches, read from the same injected snapshot the
        // panel reads. The injection lands in <head> before the plugin loader
        // boots, so it is already present here. If it is absent the component
        // stays registered and the panel reports the missing snapshot itself,
        // rather than a feature vanishing with no explanation.
        const switches = (() => {
          const injected = typeof window !== 'undefined' ? readPageGlobals() : undefined;
          const source =
            injected && typeof injected.components === 'object' && injected.components ? injected.components : null;
          return {
            memoryLab: !source || source.memoryLab !== false,
            computerUse: !source || source.computerUse !== false,
            newMate: Boolean(source && source.newMate),
          };
        })();

        // MemoryLab owns the sidebar entry and the presentation window. With the
        // component switched off, neither seat is registered at all.
        if (switches.memoryLab) {
          ctx.effect(
            () =>
              ctx.slots.inject('sidebar.panellist', () =>
                ctx.slots.register(
                  { name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => 'Memory Lab' },
                  MemoryLabIcon,
                ),
              ),
            'newmark-core-sidebar-entry',
          );

          ctx.effect(
            () =>
              ctx.slots.inject('main', () =>
                ctx.slots.register({ name: 'main', key: PANEL_ID }, MemoryLabPanel),
              ),
            'newmark-core-main-panel',
          );
        }

        {
          let NewMateMarkdown;
          try { NewMateMarkdown=require('@deepseek-ai/dsh-client-ui-primitives').MarkdownText; } catch { /* Text fallback for hosts without the shared renderer. */ }

          const mateFileLinks=text=>{const result=[];for(const m of String(text).matchAll(/\[([^\]]+)\]\((?:<([^>]+)>|([^\s)]+))\)/g)){let path=m[2]||m[3];try{if(/^file:\/\//i.test(path)){const u=new URL(path);if(u.hostname&&u.hostname!=='localhost')continue;path=decodeURIComponent(u.pathname).replace(/^\/([a-z]:)/i,'$1');}else path=decodeURIComponent(path);}catch{continue;}if(/^[a-z]:[\\/]|^\/(?!\/)/i.test(path))result.push({label:m[1],path});}return result;};
          const matePreviewDocument=html=>'<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; font-src data:; connect-src &apos;none&apos;; frame-src &apos;none&apos;; object-src &apos;none&apos;; form-action &apos;none&apos;; base-uri &apos;none&apos;"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px;font-family:system-ui,sans-serif}*{box-sizing:border-box}</style></head><body>'+html+'</body></html>';
          function nativeDocumentEntry(path){
            const definitions=ctx.get?.('documentPreviews')?.candidates?.(path)||[],entries=ctx.slots.entriesOfSlot?.('sidebar.right.tab.document')||ctx.slots.entries('sidebar.right.tab.document');
            for(const definition of definitions){const entry=entries.find(e=>e.options?.key===definition.id);if(entry?.component)return{definition,entry};}
          }
          async function openMateFile(file,id){
            const request=async action=>{const r=await fetch('/newmark-newmate',{method:'POST',headers:{'content-type':'application/json','x-newmark-newmate':'1'},body:JSON.stringify({action,id,path:file.path})});const body=await r.json();if(!r.ok||!body.ok)throw Error(body.error||tr('文件定位失败','Failed to locate file'));return body;};
            const target=await request('file-target'),native=nativeDocumentEntry(target.path);
            if(!native){await request('reveal-file');return;}
            const reveal=()=>request('reveal-file');
            try{
              const value=await request('file-content');
              const data=Uint8Array.from(atob(value.data),c=>c.charCodeAt(0));
              window.dispatchEvent(new CustomEvent('newmark-newmate-preview',{detail:{file:{path:target.path,data,version:value.version},title:file.label,reveal}}));
            }catch(error){console.debug('[newmate] native document unavailable:',error?.message);await reveal();}
          }
          const NativeDocumentBoundary=React.Component?class extends React.Component{
            constructor(props){super(props);this.state={failed:false};}
            static getDerivedStateFromError(){return{failed:true};}
            componentDidCatch(error){console.debug('[newmate] registered document renderer failed:',error?.message);Promise.resolve(this.props.reveal()).catch(()=>{});}
            render(){return this.state.failed?h('div',{role:'alert'},tr('当前原生预览不可用。','Native preview is unavailable.'),h('button',{onClick:()=>this.props.reveal()},tr('在文件管理器定位','Reveal in File Manager'))):this.props.children;}
          }:({children})=>children;
          function NewMateNativeDocument({file,reveal}){
            const locale=useLocale();
            const native=nativeDocumentEntry(file.path),scope=React.useRef('newmate-document-'+Math.random().toString(36).slice(2));
            const life=React.useMemo(()=>new AbortController(),[file.path,file.version]);
            React.useEffect(()=>()=>life.abort(),[life]);
            const binding=React.useMemo(()=>{
              if(!native)return null;
              const {definition,entry}=native,id=scope.current,store=entry.store?.create?.(id),actions=store?.actions||{};
              const injected=typeof entry.inject==='function'?entry.inject(id,actions):entry.inject||{};
              const content=definition.loading==='text-pages'?(()=>{const text=new TextDecoder('utf-8',{fatal:true}).decode(file.data);return{kind:'text',text,eof:true,pages:[{offset:1,text,lines:text.split('\n').length}]};})():definition.loading==='renderer'?undefined:{kind:'bytes',data:file.data};
              const address='dsh-resource://file/session/'+encodeURIComponent(id)+'/'+file.path.replaceAll('\\','/').split('/').map(encodeURIComponent).join('/');
              const tab={id,contentId:address,navigation:{params:{}},signal:life.signal};
              const emptySnapshot={};
              const useStore=selector=>{const value=React.useSyncExternalStore(store?.subscribe||(()=>()=>{}),store?.getSnapshot||(()=>emptySnapshot),store?.getSnapshot||(()=>emptySnapshot));return typeof selector==='function'?selector(value):value;};
              return{entry,props:{...injected,content,resourceAddress:address,wrap:false,actions,useStore,useTabInfo:()=>({tab}),useResource:()=>({phase:'ready',value:{absolutePath:file.path,version:file.version}}),useInteractivePreview:selector=>typeof selector==='function'?selector(false):false,retainTab:()=>{},readRelated:async()=>({ok:false,error:{code:'UNAVAILABLE',message:tr('仅展示当前已引用的文件','Only currently referenced files are shown')}}),addResource:()=>{},setResources:()=>{},scrollportRef:()=>{},t:entry.locale?ctx.get?.('locale')?.bind?.(entry.locale):key=>key}};
            },[file.path,file.version,native?.definition?.id,native?.entry]);
            React.useEffect(()=>()=>binding?.props.actions.forget?.(scope.current),[binding]);
            if(!binding)return h('button',{onClick:reveal},tr('在文件管理器定位','Reveal in File Manager',locale));
            return h(NativeDocumentBoundary,{key:file.path+file.version,reveal},h(binding.entry.component,binding.props));
          }
          function NewMateInteractive({html,index}){
            const locale=useLocale();
            const [expanded,setExpanded]=React.useState(false),[sourceOpen,setSourceOpen]=React.useState(false);
            const srcDoc=React.useMemo(()=>expanded?matePreviewDocument(html):null,[expanded,html]);
            function togglePreview(){
              if(expanded)setSourceOpen(false);
              setExpanded(!expanded);
            }
            return h('section',{className:'nm-inline-ui','aria-label':tr('交互回复 ','Interactive reply ',locale)+(index+1)},
              h('div',{className:'nm-inline-toolbar'},
                h('span',null,tr('交互页面','Interactive Page',locale)),
                h('button',{onClick:togglePreview,'aria-expanded':expanded},expanded?tr('收起','Collapse',locale):tr('展开','Expand',locale)),
                h('button',{onClick:()=>setSourceOpen(v=>!v),'aria-expanded':sourceOpen},sourceOpen?tr('隐藏源码','Hide Source',locale):tr('源码','Source',locale)),
                h('button',{onClick:()=>navigator.clipboard?.writeText(html)},tr('复制代码','Copy Code',locale))),
              // Removing the frame destroys its browsing context and stops scripts, timers and drawing.
              expanded&&h('iframe',{title:tr('NewMate 交互回复 ','NewMate Interactive Reply ',locale)+(index+1),sandbox:'allow-scripts',referrerPolicy:'no-referrer',srcDoc,style:{height:'70vh',width:'100%',border:0,display:'block',background:'white'}}),
              sourceOpen&&h('pre',null,html));
          }
          function NewMateReply({message}){
            const locale=useLocale();
            const [fileError,setFileError]=React.useState('');
            const openFile=file=>{setFileError('');openMateFile(file,message.id).catch(error=>setFileError(error.message));};
            const text=message.text||'',artifacts=[...text.matchAll(/^\x60{3}html[^\n]*\n([\s\S]*?)^\x60{3}\s*$/gim)].slice(0,8),files=mateFileLinks(text);
            let prose=text;for(const a of artifacts)prose=prose.replace(a[0],'');
            const show=detail=>window.dispatchEvent(new CustomEvent('newmark-newmate-preview',{detail}));
            if(NewMateMarkdown)prose=prose.replace(/\[([^\]]+)\]\((?:<([^>]+)>|([^\s)]+))\)/g,match=>mateFileLinks(match).length?'`'+mateFileLinks(match)[0].label.replaceAll('`','')+'`':match);
            const fileMentions={resolve:value=>{const file=files.find(f=>f.label===value||f.path===value);return file?{title:file.path,label:tr('打开文件 ','Open file ',locale)+file.label,open:()=>openFile(file)}:undefined;}};
            const mdLabels=locale==='en'?NEWMATE_MARKDOWN_LABELS_EN:newMateMarkdownLabels;
            return h(React.Fragment,null,h('div',{className:'nm-reply-body'},NewMateMarkdown?h(NewMateMarkdown,{text:prose,labels:mdLabels,fileMentions}):prose),fileError&&h('p',{role:'alert'},fileError),
              !NewMateMarkdown&&files.length>0&&h('div',{className:'nm-file-links'},...files.map((file,i)=>h('button',{key:i,className:'nm-file-link',title:file.path,onClick:()=>openFile(file)},'↗ '+file.label))),
              ...artifacts.map((a,i)=>h(NewMateInteractive,{key:i,html:a[1],index:i})));
          }
          const newMateMarkdownLabels=Object.freeze({code:Object.freeze({copyLabel:'复制',copiedLabel:'已复制'}),footnotes:'注释'});
          const NEWMATE_MARKDOWN_LABELS_EN=Object.freeze({code:Object.freeze({copyLabel:'Copy',copiedLabel:'Copied'}),footnotes:'Footnotes'});
          function NewMateIcon(props){const size=typeof props?.size==='number'?props.size:18;return h('span',{style:{width:size,height:size,display:'inline-flex',alignItems:'center',justifyContent:'center',overflow:'hidden',flexShrink:0,opacity:.84},'aria-hidden':true},h('img',{src:'/newmark-newmate/avatar.png',alt:'',width:Math.round(size*1.15),height:size,style:{display:'block',objectFit:'contain',transform:'scale(1.65) scaleX(-1)',filter:'grayscale(1)'}}));}
          const NEWMATE_CHAT_CSS = `
            .nm-todo{position:absolute;z-index:12;right:0;top:0;bottom:0;width:min(460px,100%);display:flex;flex-direction:column;background:var(--dsw-alias-bg-base, Canvas);border-left:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));box-shadow:-12px 0 36px #0002}.nm-todo>header{display:flex;align-items:center;justify-content:space-between;padding:20px 22px;border-bottom:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-todo header strong{font-size:16px}.nm-todo header p,.nm-todo-hint{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));margin:5px 0 0}.nm-todo-scroll{overflow:auto;padding:20px 22px}.nm-todo-form{display:grid;gap:14px;padding-bottom:18px}.nm-todo-form label{display:grid;gap:7px;font-size:12px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-todo-form input,.nm-todo-form textarea,.nm-todo-form select{width:100%;padding:10px 12px;background:var(--nm-surface);border:1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));border-radius:10px;color:var(--dsw-alias-label-primary, CanvasText)}.nm-todo-form textarea{resize:vertical;line-height:1.6}.nm-todo-form>button{justify-self:end}.nm-todo-form input[type=datetime-local]{color-scheme:var(--nm-color-scheme,normal)}.nm-todo-list{margin-top:22px}.nm-todo-item{padding:16px 0;border-top:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-todo-meta{display:flex;justify-content:space-between;gap:10px;font-size:11px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-todo-item p{white-space:pre-wrap;overflow-wrap:anywhere;margin:10px 0;line-height:1.7}.nm-todo-item button{font-size:12px;padding:4px 0}.nm-todo-item[data-status=cancelled],.nm-todo-item[data-status=delivered]{opacity:.6}.nm-todo-item small{display:block;color:var(--dsw-alias-state-error-primary, CanvasText)}.nm-todo-empty{font-size:13px;line-height:1.8;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}@media(max-width:620px){.nm-header{flex-wrap:wrap}.nm-header-actions{margin-left:auto}}
            .nm-page .nm-reply-body{white-space:normal}.nm-page .nm-reply-body .md-code-block{isolation:isolate}.nm-page .nm-reply-body .md-code-block>:first-child:not(:has(pre)){position:static;z-index:auto;margin-block:0}.nm-page .nm-reply-body code:has(>button[aria-label^="打开文件 "]),.nm-page .nm-reply-body code:has(>button[aria-label^="Open file "]){background:transparent;border:0;border-radius:0;padding:0;font:inherit;box-shadow:none}.nm-page .nm-reply-body button[aria-label^="打开文件 "],.nm-page .nm-reply-body button[aria-label^="Open file "]{display:inline;padding:0;border:0;border-radius:0;background:transparent;font:inherit;font-weight:600;text-decoration:underline;text-underline-offset:3px;box-shadow:none}.nm-page .nm-reply-body button[aria-label^="打开文件 "] svg,.nm-page .nm-reply-body button[aria-label^="Open file "] svg{display:none}.nm-page .nm-reply-body button[aria-label^="打开文件 "]:hover,.nm-page .nm-reply-body button[aria-label^="Open file "]:hover{background:transparent;text-decoration-thickness:2px}
            .nm-inline-ui{margin:14px 0;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:12px;overflow:hidden;background:var(--nm-surface)}.nm-inline-toolbar{display:flex;align-items:center;gap:6px;padding:8px 12px;font-size:12px}.nm-inline-toolbar>span{flex:1;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-inline-ui pre{margin:0;padding:14px;max-height:360px;overflow:auto;white-space:pre-wrap;font:12px/1.6 monospace}.nm-native-document{flex:1;min-height:0;overflow:auto;padding:12px;position:relative}.nm-file-links{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.nm-page .nm-file-link{border:0;border-radius:0;background:transparent;font-weight:600;color:var(--dsw-alias-brand-primary, LinkText);text-decoration:underline;text-align:left;padding:4px 0}.nm-artifact{display:flex;align-items:center;gap:12px;padding:14px 16px;margin:14px 0;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:12px;background:var(--nm-surface)}.nm-artifact div{flex:1}.nm-artifact p{font-size:12px;margin:4px 0;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-preview{position:absolute;z-index:10;right:0;top:0;bottom:0;width:min(55%,820px);min-width:min(360px,100%);display:flex;flex-direction:column;background:var(--dsw-alias-bg-base, Canvas);border-left:1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));box-shadow:-10px 0 30px #0002}.nm-preview.expanded{width:100%;min-width:0}.nm-preview header{display:flex;gap:6px;align-items:center;padding:14px;border-bottom:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-preview header strong{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.nm-preview iframe{width:100%;flex:1;min-height:0;border:0;background:white}.nm-preview pre{margin:0;padding:18px;overflow:auto;flex:1;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.7 monospace}.nm-preview-path{padding:8px 16px;font-size:11px;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}
            .nm-page{--nm-surface:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 6%,var(--dsw-alias-bg-layer-1,Canvas));height:100%;width:100%;min-height:0;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);background:var(--dsw-alias-bg-base, Canvas);color:var(--dsw-alias-label-primary, CanvasText);font:inherit;font-size:14px;position:relative}
            .nm-page *{box-sizing:border-box}.nm-page button,.nm-page input,.nm-page textarea{font:inherit;color:inherit}.nm-page button{cursor:pointer;transition:background .15s,opacity .15s;border:1px solid transparent;border-radius:9px;background:transparent;padding:8px 12px}.nm-page button:where(:not(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover, var(--nm-surface))}.nm-page button:focus-visible,.nm-page textarea:focus-visible,.nm-page input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, LinkText);outline-offset:2px}.nm-page button:disabled{opacity:.45;cursor:default}
            .nm-history{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));background:var(--nm-surface);padding:20px 12px 12px;gap:16px}.nm-history-heading{display:flex;align-items:center;justify-content:space-between;padding:0 8px;font-size:15px;font-weight:600}.nm-new{width:100%;border-color:var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));text-align:left;min-height:40px}.nm-search{width:100%;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:9px;background:transparent}.nm-thread-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:5px}.nm-thread{position:relative;border-radius:10px}.nm-thread.active{background:var(--dsw-alias-interactive-bg-hover, var(--nm-surface))}.nm-page .nm-thread-main{width:100%;text-align:left;padding:12px;display:grid;gap:6px}.nm-thread-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500;padding-right:9px}.nm-thread-date{color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));font-size:11px}.nm-thread-actions{display:flex;justify-content:flex-end;padding:0 5px 5px;gap:2px}.nm-thread-actions button{font-size:11px;padding:4px 7px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-history-footer{display:grid;gap:5px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-history-empty{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));padding:12px}.nm-unread{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary, LinkText);margin-right:6px}
            .nm-main{min-width:0;min-height:0;display:grid;grid-template-rows:auto minmax(0,1fr) auto}.nm-header{min-height:76px;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 28px;border-bottom:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-heading{min-width:0;display:grid;gap:5px}.nm-heading h2{font-size:16px;margin:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.nm-subtitle{font-size:12px;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nm-header-actions{display:flex;align-items:center;gap:4px;flex-shrink:0}.nm-header-actions>button{font-size:12px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));min-height:34px}.nm-header-actions>button:hover:not(:disabled){color:var(--dsw-alias-label-primary, CanvasText)}.nm-brand{display:flex;align-items:center;gap:12px;min-width:0}.nm-brand-mark{width:34px;height:34px;display:grid;place-items:center;overflow:hidden;border-radius:10px;background:var(--nm-surface);flex-shrink:0}.nm-brand-mark img{width:27px;height:27px;object-fit:contain;transform:scale(1.65);opacity:.9}.nm-page .nm-switch{display:flex;align-items:center;gap:9px;white-space:nowrap;font-size:12px}.nm-switch-track{width:31px;height:18px;border-radius:12px;background:var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));position:relative}.nm-switch-track:after{content:'';position:absolute;width:12px;height:12px;background:white;top:3px;left:3px;border-radius:50%;transition:transform .18s}.nm-switch[aria-checked=true] .nm-switch-track{background:var(--dsw-alias-brand-primary, LinkText)}.nm-switch[aria-checked=true] .nm-switch-track:after{transform:translateX(13px);background:var(--dsw-alias-bg-base, Canvas)}.nm-history-toggle{display:inline-block}.nm-history-view{height:100%;overflow:auto;padding:24px 32px}.nm-history-view .nm-thread-list{max-width:760px;margin:auto;overflow:visible;gap:4px}.nm-history-view .nm-thread-main{min-height:64px;border-bottom:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:0;padding:14px 12px}.nm-history-view .nm-thread-main:hover{border-radius:9px}.nm-history-view .nm-thread-title{font-size:14px}.nm-history-view .nm-header{padding:0 12px 20px;max-width:760px;margin:auto}.nm-history-reading .nm-header{min-width:0}.nm-history-view .nm-search{max-width:760px;display:block;margin:16px auto}.nm-history-reading{min-height:0;min-width:0;overflow:hidden;display:grid;grid-template-rows:auto minmax(0,1fr);height:100%}.nm-feed{overflow:auto;min-height:0;padding:28px 32px;scrollbar-gutter:stable;scroll-padding-block:24px}.nm-feed:empty{padding:0}.nm-message{max-width:760px;margin:0 auto 28px;line-height:1.8;font-size:14px}.nm-message-label{display:flex;gap:9px;align-items:center;font-size:12px;font-weight:600;margin-bottom:8px}.nm-avatar{width:25px;height:25px;display:grid;place-items:center;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover, var(--nm-surface));font-size:12px;overflow:hidden}.nm-message time{font-weight:400;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));font-size:11px}.nm-message-body{white-space:pre-wrap;overflow-wrap:anywhere}.nm-message.user{display:flex;flex-direction:column;align-items:flex-end}.nm-message.user .nm-message-body{max-width:88%;padding:12px 17px;border-radius:14px 14px 4px 14px;background:var(--nm-surface)}.nm-proactive{font-weight:400;color:var(--dsw-alias-brand-primary, LinkText);font-size:11px}.nm-source{font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));background:var(--nm-surface);color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));line-height:1.5}.nm-source[data-source="wechat_clawbot"]{color:var(--dsw-alias-state-success-primary, CanvasText);border-color:color-mix(in srgb,currentColor 32%,transparent);background:color-mix(in srgb,currentColor 10%,transparent)}.nm-welcome{height:100%;min-height:240px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;padding:24px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-welcome-mark{width:56px;height:56px;border-radius:18px;display:grid;place-items:center;font-size:23px;color:var(--dsw-alias-label-primary, CanvasText);background:var(--nm-surface)}.nm-welcome h3{margin:4px 0 0;font-size:21px;font-weight:500;color:var(--dsw-alias-label-primary, CanvasText)}.nm-welcome p{font-size:13px;line-height:1.8;max-width:360px;margin:0;white-space:pre-line}.nm-prompts{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:6px}.nm-prompts button{border-color:var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));font-size:12px;padding:9px 14px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-prompts button:hover{border-color:var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));color:var(--dsw-alias-label-primary, CanvasText)}
            .nm-composer-wrap{position:relative;padding:8px 28px 18px;background:var(--dsw-alias-bg-base, Canvas)}.nm-page .nm-scroll-bottom{position:absolute;left:50%;bottom:calc(100% + 12px);transform:translateX(-50%);z-index:4;display:inline-flex;align-items:center;gap:6px;padding:6px 13px;border:1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));border-radius:999px;background:var(--nm-surface);color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));font-size:12px;line-height:1.2;box-shadow:0 6px 20px #0000003d;backdrop-filter:blur(8px);white-space:nowrap;transition:background .15s,color .15s,border-color .15s,transform .15s}.nm-page .nm-scroll-bottom:hover{background:var(--nm-surface);color:var(--dsw-alias-label-primary, CanvasText);border-color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));transform:translateX(-50%) translateY(-1px)}.nm-page .nm-scroll-bottom svg{flex-shrink:0}.nm-composer{max-width:760px;margin:auto;padding:13px 15px 10px;border:1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));border-radius:16px;background:var(--nm-surface)}.nm-composer textarea{display:block;width:100%;resize:none;caret-color:var(--dsw-alias-label-primary, CanvasText);min-height:54px;max-height:150px;background:transparent;border:0;outline:none;line-height:1.6;padding:0}.nm-composer:focus-within{border-color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas))}.nm-page .nm-composer textarea:focus-visible{outline:none}.nm-composer textarea::placeholder{color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));opacity:1}.nm-composer-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:8px}.nm-composer-hint{margin-left:auto;margin-right:2px;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}.nm-page button.nm-send{background:var(--dsw-alias-button-primary-fill,CanvasText);color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-primary-inverted,Canvas));font-size:12px;padding:7px 16px}.nm-page button.nm-send:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,CanvasText));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-primary-inverted,Canvas))}.nm-page button.nm-send:active:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,CanvasText));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-primary-inverted,Canvas));opacity:.88}.nm-page button.nm-send:disabled{background:var(--dsw-alias-button-primary-fill,CanvasText);color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-primary-inverted,Canvas))}.nm-error{max-width:760px;margin:0 auto 8px;font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary, CanvasText)}.nm-pending{font-size:12px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));max-width:760px;margin:12px auto}.nm-live{font-size:11px;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas))}.nm-question{max-width:760px;margin:0 auto 10px;border:1px solid var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 20%, transparent));border-radius:12px;padding:14px 16px;background:var(--nm-surface)}.nm-question-text{margin:0 0 10px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary, CanvasText)}.nm-option{display:block;width:100%;text-align:left;margin:0 0 8px;padding:9px 12px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:9px;background:transparent;color:inherit;cursor:pointer;font-size:12px;line-height:1.5}.nm-option:hover{border-color:var(--dsw-alias-brand-primary, LinkText)}.nm-option:disabled{opacity:.55;cursor:default}.nm-option-label{font-weight:600}.nm-option-desc{display:block;margin-top:3px;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));font-size:11px}.nm-cu-approval{position:absolute;inset:0;z-index:30;display:grid;place-items:center;padding:20px;background:#0006}.nm-cu-approval .nm-question{width:min(100%,460px);max-height:90%;overflow:auto;margin:0;background:var(--nm-surface)}.nm-question-manual{display:flex;gap:8px;margin-top:4px}.nm-question-manual input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:8px;background:var(--dsw-alias-bg-base, Canvas);color:inherit;font-size:12px}.nm-question-manual button{padding:8px 14px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:8px;background:var(--nm-surface);color:inherit;cursor:pointer;font-size:12px}.nm-live-thought{max-width:760px;margin:0 auto 8px;padding-left:9px;border-left:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));font-size:11px;line-height:1.7;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));white-space:pre-wrap;overflow-wrap:anywhere;max-height:140px;overflow:auto}.nm-task-notice{max-width:760px;margin:-12px auto 22px;font-size:11px;line-height:1.6;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas));display:flex;align-items:center;gap:8px}.nm-task-notice.current{color:var(--dsw-alias-state-error-primary, CanvasText)}.nm-rename{display:flex;gap:4px;padding:7px}.nm-rename input{width:100%;min-width:0;background:transparent;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:5px;padding:6px}
            @media(max-width:760px){.nm-page{grid-template-columns:minmax(0,1fr)}.nm-history{display:none}.nm-history-open .nm-history{display:flex;position:absolute;left:0;top:72px;bottom:0;width:240px;z-index:5;box-shadow:12px 0 35px #0003}.nm-history-toggle{display:inline-block}.nm-header{padding:14px 16px;gap:8px}.nm-header-actions{gap:2px}.nm-feed{padding:22px 18px}.nm-composer-wrap{padding:8px 16px 14px}.nm-subtitle{font-size:11px}.nm-message.user .nm-message-body{max-width:94%}}@media(prefers-reduced-motion:reduce){.nm-page *{transition:none}}
            .nm-attachments{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}.nm-attach{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:3px 8px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:999px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0 6px 6px 0}.nm-attach-size{opacity:.65}.nm-page .nm-attach button{border:0;background:transparent;padding:0 2px;font-size:12px;color:inherit;opacity:.7}.nm-page .nm-attach button:hover{opacity:1}.nm-composer-tools{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto}.nm-page .nm-attach-btn{display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));border-radius:9px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));white-space:nowrap}.nm-page .nm-attach-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary, CanvasText)}.nm-page button.nm-voice-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;margin:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));cursor:pointer;transition:background .14s ease,color .14s ease}.nm-page button.nm-voice-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, CanvasText 8%, transparent));color:var(--dsw-alias-label-primary, CanvasText)}.nm-page button.nm-voice-btn.recording{color:var(--dsw-alias-state-error-primary, rgb(239, 68, 68));background:color-mix(in srgb,currentColor 14%,transparent)}.nm-page button.nm-voice-btn.busy{opacity:.55;cursor:wait}.nm-load-older{display:flex;justify-content:center;max-width:760px;margin:0 auto 20px}.nm-load-older button{font-size:12px;color:var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 76%, Canvas));border:1px solid var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent));padding:6px 14px;border-radius:999px}.nm-epoch-divider{max-width:760px;margin:18px auto 24px;display:flex;align-items:center;gap:12px;font-size:11px;color:var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 62%, Canvas))}.nm-epoch-divider::before,.nm-epoch-divider::after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, transparent))}.nm-refresh-banner{max-width:760px;margin:12px auto;font-size:12px;color:var(--dsw-alias-brand-primary, LinkText)}`;
          const NEWMATE_GREETINGS = {
            morning: [
              ['早上好！', 'Good morning!'],
              ['早安，新的一天开始了。', 'Morning! A new day begins.'],
              ['早上好，慢慢进入今天的节奏。', 'Morning! Ease into the day at your own pace.'],
              ['早安，愿今天有个顺利的开头。', 'Good morning! Hope your day is off to a smooth start.'],
              ['早上好，今天也从一件小事开始吧。', 'Morning! One small thing is a fine place to start.'],
              ['早安，祝你有个轻松的早晨。', 'Good morning! Hope you have an easy morning.'],
              ['早上好，很高兴今天见到你。', 'Good morning! Glad to see you today.'],
            ],
            noon: [
              ['中午好！', 'Hello! Hope midday finds you well.'],
              ['中午好，忙的话也记得歇一会儿。', 'Hello! If it’s a busy day, take a moment to pause.'],
              ['中午好，祝你午餐愉快。', 'Hope you have a lovely lunch.'],
              ['到中午了，给自己留点休息时间吧。', 'It’s midday. A little break might feel good.'],
              ['中午好，愿你有个轻松的午间。', 'Hope you have a quiet moment around midday.'],
              ['中午好，半天过去了，慢慢来就好。', 'Halfway through the day. No need to rush.'],
              ['午安，愿这会儿能放松一下。', 'Hello! Hope you get a chance to unwind over lunch.'],
            ],
            afternoon: [
              ['下午好！', 'Good afternoon!'],
              ['下午好，接下来按自己的节奏来。', 'Good afternoon! Take the rest of the day at your own pace.'],
              ['下午好，祝接下来的事都顺利。', 'Good afternoon! Hope things go smoothly from here.'],
              ['下午好，给自己留个喝水的空当。', 'Afternoon! A quick water break might be nice.'],
              ['下午好，手边的事可以一件一件来。', 'Good afternoon! One thing at a time is plenty.'],
              ['下午好，愿你今天还有些清闲。', 'Afternoon! Hope there’s a little breathing room left in your day.'],
              ['下午好，很高兴这会儿见到你。', 'Good afternoon! It’s nice to see you.'],
            ],
            evening: [
              ['晚上好！', 'Good evening!'],
              ['晚上好，愿今晚过得轻松。', 'Good evening! Hope you have a relaxing night.'],
              ['晚上好，给今天留一点收尾的时间。', 'Good evening! A little time to wind down can feel good.'],
              ['晚上好，做不完的事可以留给明天。', 'Evening! Some things can wait until tomorrow.'],
              ['晚上好，愿你今晚有一段安静的时间。', 'Good evening! Hope you get a quiet moment to yourself.'],
              ['晚上好，今天也辛苦了。', 'Good evening! Hope you can take it easy after today.'],
              ['晚上好，祝你今晚休息得好。', 'Good evening! Hope you get some good rest tonight.'],
            ],
          };

          function newMateGreeting(now, locale) {
            const hour = now.getHours();
            const period = hour < 5 || hour >= 18 ? 'evening'
              : hour < 11 ? 'morning' : hour < 14 ? 'noon' : 'afternoon';
            const civilDay = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
            const greetings = NEWMATE_GREETINGS[period];
            const index = ((civilDay % greetings.length) + greetings.length) % greetings.length;
            const [zh, en] = greetings[index];
            return locale === 'en' ? en : zh;
          }

          function encodePcm16Wav(samples) {
            const out = new ArrayBuffer(44 + samples.length * 2);
            const view = new DataView(out);
            const str = (off, txt) => { for (let i = 0; i < txt.length; i++) view.setUint8(off + i, txt.charCodeAt(i)); };
            str(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
            str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
            view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
            str(36, 'data'); view.setUint32(40, samples.length * 2, true);
            for (let i = 0; i < samples.length; i++) {
              const s = Math.max(-1, Math.min(1, samples[i]));
              view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            }
            return new Uint8Array(out);
          }
          function resampleTo16k(input, inputRate) {
            if (!input || !input.length) return new Float32Array(0);
            if (inputRate === 16000) return new Float32Array(input);
            const ratio = inputRate / 16000;
            const outLen = Math.max(1, Math.floor(input.length / ratio));
            const out = new Float32Array(outLen);
            for (let i = 0; i < outLen; i++) {
              const pos = i * ratio;
              const idx = Math.floor(pos);
              const frac = pos - idx;
              const s0 = input[idx] || 0;
              const s1 = input[Math.min(idx + 1, input.length - 1)] || s0;
              out[i] = s0 + (s1 - s0) * frac;
            }
            return out;
          }
          function mergeFloat32Chunks(chunks, maxSamples) {
            let total = 0;
            for (const c of chunks) total += c.length;
            const capped = Math.min(total, maxSamples);
            const out = new Float32Array(capped);
            let off = 0;
            for (const c of chunks) {
              if (off >= capped) break;
              const take = Math.min(c.length, capped - off);
              out.set(take === c.length ? c : c.subarray(0, take), off);
              off += take;
            }
            return out;
          }
          function applyVoiceOverlay(currentText, overlay, spoken, commit) {
            const prev = String(currentText || '');
            const textSpoken = String(spoken || '').trim();
            if (!textSpoken) {
              if (commit) { overlay.len = 0; overlay.lastText = ''; overlay.start = prev.length; }
              return prev;
            }
            const matchesSpan = overlay.len > 0 && overlay.start >= 0
              && overlay.start + overlay.len <= prev.length
              && prev.slice(overlay.start, overlay.start + overlay.len) === overlay.lastText;
            let anchor, next;
            if (matchesSpan) {
              anchor = overlay.start;
              next = prev.slice(0, overlay.start) + textSpoken + prev.slice(overlay.start + overlay.len);
            } else {
              const sep = prev && !/\s$/.test(prev) ? ' ' : '';
              anchor = prev.length + sep.length;
              next = prev + sep + textSpoken;
            }
            if (commit) {
              overlay.start = anchor + textSpoken.length;
              overlay.len = 0;
              overlay.lastText = '';
            } else {
              overlay.start = anchor;
              overlay.len = textSpoken.length;
              overlay.lastText = textSpoken;
            }
            return next;
          }

          const globalVoiceController = (() => {
            const state = {
              voice: { active: false, phase: 'idle', source: '', rev: -1, sessionId: '', startedAt: 0, error: '' },
              draft: { text: '', rev: -1, source: '' },
              pageRecorder: null,
              draftTimer: null,
              listeners: new Set(),
            };
            const emit = () => {
              const snap = { voice: { ...state.voice }, draft: { ...state.draft } };
              for (const fn of state.listeners) { try { fn(snap); } catch {} }
            };
            // Voice rolling partials and overlay corrections may settle into the page input
            // only while voice is recording or finishing its final transcription. With voice
            // off, late STT results / debug echoes must not re-render and reset an IME composition.
            const voiceDraftWindowOpen = () => state.voice.active === true || state.voice.phase === 'transcribing';
            const syncFromServer = (payload) => {
              if (!payload || typeof payload !== 'object') return;
              let changed = false;
              // Apply voice state first: a snapshot may carry the final idle state together
              // with a late draft; that draft must already be judged against the new state.
              if (payload.globalVoice && typeof payload.globalVoice === 'object') {
                const gv = payload.globalVoice;
                const rev = Number.isFinite(gv.rev) ? Number(gv.rev) : -1;
                if (rev > state.voice.rev || (rev === state.voice.rev && (gv.phase !== state.voice.phase || gv.active !== state.voice.active))) {
                  const prevActive = state.voice.active;
                  state.voice = {
                    active: gv.active === true,
                    phase: String(gv.phase || (gv.active ? 'recording' : 'idle')),
                    source: String(gv.source || ''),
                    rev,
                    sessionId: String(gv.sessionId || ''),
                    startedAt: Number(gv.startedAt) || 0,
                    error: String(gv.error || ''),
                  };
                  if (prevActive && !state.voice.active && state.pageRecorder) {
                    state.pageRecorder.stop();
                  }
                  changed = true;
                }
              }
              if (payload.sharedDraft && typeof payload.sharedDraft === 'object') {
                const sd = payload.sharedDraft;
                const rev = Number.isFinite(sd.rev) ? Number(sd.rev) : -1;
                const source = String(sd.source || '');
                if (rev > state.draft.rev && (source !== 'voice' || voiceDraftWindowOpen())) {
                  state.draft = { text: String(sd.text || ''), rev, source };
                  changed = true;
                }
              }
              if (changed) emit();
            };
            const postDraftNow = async (text, source = 'page') => {
              try {
                const r = await fetch('/newmark-newmate', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' },
                  body: JSON.stringify({ action: 'draft', text, source }),
                });
                const v = await r.json().catch(() => null);
                if (r.ok && v?.ok && v.sharedDraft) syncFromServer({ sharedDraft: v.sharedDraft });
              } catch {}
            };
            const reportDraft = (text, { immediate = false } = {}) => {
              const next = String(text || '');
              state.draft = { ...state.draft, text: next, source: 'page' };
              clearTimeout(state.draftTimer);
              if (immediate) {
                state.draftTimer = null;
                postDraftNow(next, 'page');
              } else {
                state.draftTimer = setTimeout(() => { state.draftTimer = null; postDraftNow(next, 'page'); }, 130);
              }
            };
            const startPageFallbackRecorder = async (locale, initialStatus) => {
              const AudioCtx = window.AudioContext || window.webkitAudioContext;
              if (!navigator.mediaDevices?.getUserMedia || typeof AudioCtx !== 'function') {
                await fetch('/newmark-newmate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: JSON.stringify({ action: 'voice', active: false, phase: 'error', error: tr('当前环境不支持实时录音输入', 'Live voice recording is unavailable in this environment', locale) }) }).catch(() => {});
                return;
              }
              let stream = null, audioCtx = null, sourceNode = null, procNode = null, zeroGain = null;
              let tickTimer = null;
              const abort = new AbortController();
              const stopCaptureNodes = () => {
                clearInterval(tickTimer);
                try { procNode?.disconnect?.(); } catch {}
                try { sourceNode?.disconnect?.(); } catch {}
                try { zeroGain?.disconnect?.(); } catch {}
                try { stream?.getTracks?.().forEach(t => t.stop()); } catch {}
                try { if (audioCtx && audioCtx.state !== 'closed') audioCtx.close(); } catch {}
              };
              const cleanup = () => {
                stopCaptureNodes();
                if (state.pageRecorder?.abort === abort) state.pageRecorder = null;
              };
              try {
                stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                audioCtx = new AudioCtx();
                if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
                const maxSamples = Math.max(16000, Math.floor((Number(initialStatus?.maxDurationSeconds) || 120) * 16000));
                let segmentChunks = [], segmentSamples = 0, lastSentSamples = 0;
                let lastSpeechAt = Date.now(), lastReqStartedAt = 0, segmentHasSpeech = false;
                let inFlightPromise = null, seq = 0, lastAppliedSeq = 0, stopping = false;
                const overlay = { start: state.draft.text.length, len: 0, lastText: '' };

                const runTranscribe = (snapChunks, { commit }) => {
                  const thisSeq = ++seq;
                  lastReqStartedAt = Date.now();
                  const samples = mergeFloat32Chunks(snapChunks, maxSamples);
                  if (samples.length < 1600) return Promise.resolve();
                  const wav = encodePcm16Wav(samples);
                  const promise = (async () => {
                    try {
                      const trRes = await fetch('/newmark-newmate/stt/transcribe', {
                        method: 'POST',
                        headers: { 'content-type': 'audio/wav', 'x-newmark-newmate': '1' },
                        body: wav,
                        signal: abort.signal,
                      });
                      const trBody = await trRes.json().catch(() => ({}));
                      if (abort.signal.aborted) return;
                      if (!trRes.ok || !trBody.ok) {
                        if (commit) {
                          state.voice = { ...state.voice, error: trBody.error || tr('语音转写失败', 'Speech transcription failed', locale) };
                          emit();
                        }
                        return;
                      }
                      if (thisSeq < lastAppliedSeq) return;
                      lastAppliedSeq = thisSeq;
                      if (!(state.voice.active === true || state.voice.phase === 'transcribing')) return;
                      const spoken = String(trBody.text || '').trim();
                      const next = applyVoiceOverlay(state.draft.text, overlay, spoken, commit);
                      if (next !== state.draft.text) {
                        state.draft = { text: next, rev: state.draft.rev + 1, source: 'voice' };
                        emit();
                        await postDraftNow(next, 'voice');
                      }
                    } catch (err) {
                      if (!abort.signal.aborted && commit) {
                        state.voice = { ...state.voice, error: err?.message || String(err) };
                        emit();
                      }
                    } finally {
                      if (inFlightPromise === promise) inFlightPromise = null;
                    }
                  })();
                  inFlightPromise = promise;
                  return promise;
                };

                sourceNode = audioCtx.createMediaStreamSource(stream);
                procNode = audioCtx.createScriptProcessor(4096, 1, 1);
                zeroGain = audioCtx.createGain();
                zeroGain.gain.value = 0;
                procNode.onaudioprocess = ev => {
                  if (stopping || abort.signal.aborted) return;
                  const ch = ev.inputBuffer.getChannelData(0);
                  const down = resampleTo16k(ch, audioCtx.sampleRate || 48000);
                  if (!down.length) return;
                  let sumSq = 0;
                  for (let i = 0; i < down.length; i++) sumSq += down[i] * down[i];
                  if (Math.sqrt(sumSq / down.length) > 0.012) {
                    segmentHasSpeech = true;
                    lastSpeechAt = Date.now();
                  }
                  segmentChunks.push(down);
                  segmentSamples += down.length;
                };
                sourceNode.connect(procNode);
                procNode.connect(zeroGain);
                zeroGain.connect(audioCtx.destination);

                tickTimer = setInterval(() => {
                  if (stopping || abort.signal.aborted || inFlightPromise || !segmentHasSpeech) return;
                  if (!(state.voice.active === true || state.voice.phase === 'transcribing')) return;
                  const now = Date.now();
                  if (now - lastSpeechAt >= 850 || segmentSamples >= 16000 * 15) {
                    const snap = segmentChunks;
                    segmentChunks = []; segmentSamples = 0; lastSentSamples = 0; segmentHasSpeech = false;
                    runTranscribe(snap, { commit: true });
                  } else if (segmentSamples - lastSentSamples >= 8000 && now - lastReqStartedAt >= 850) {
                    const snap = segmentChunks.slice();
                    lastSentSamples = segmentSamples;
                    runTranscribe(snap, { commit: false });
                  }
                }, 180);

                let finishResolve;
                const finished = new Promise(resolve => { finishResolve = resolve; });
                state.pageRecorder = {
                  abort,
                  stop: () => { if (stopping) return; stopping = true; stopCaptureNodes(); finishResolve?.(); },
                  cancel: () => { stopping = true; abort.abort(); cleanup(); finishResolve?.(); },
                };
                if (!state.voice.active) { state.pageRecorder.stop(); }
                await finished;
                if (abort.signal.aborted) return;
                if (inFlightPromise) {
                  state.voice = { ...state.voice, phase: 'transcribing' };
                  emit();
                  await inFlightPromise;
                }
                if (abort.signal.aborted) return;
                if ((segmentHasSpeech && segmentSamples >= 1600) || (overlay.len > 0 && segmentSamples > lastSentSamples && segmentSamples >= 1600)) {
                  state.voice = { ...state.voice, phase: 'transcribing' };
                  emit();
                  const tailSnap = segmentChunks;
                  segmentChunks = []; segmentSamples = 0; lastSentSamples = 0; segmentHasSpeech = false;
                  await runTranscribe(tailSnap, { commit: true });
                }
              } catch (err) {
                if (!abort.signal.aborted) {
                  await fetch('/newmark-newmate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: JSON.stringify({ action: 'voice', active: false, phase: 'error', error: err?.message || String(err) }) }).catch(() => {});
                }
              } finally {
                cleanup();
                if (!abort.signal.aborted) {
                  const r = await fetch('/newmark-newmate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: JSON.stringify({ action: 'voice', active: false, phase: 'idle' }) }).catch(() => null);
                  const v = r ? await r.json().catch(() => null) : null;
                  if (v) syncFromServer(v);
                }
              }
            };
            const toggleVoice = async (locale) => {
              if (state.voice.phase === 'requesting' || state.voice.phase === 'transcribing') return;
              if (state.voice.active) {
                if (state.pageRecorder) { state.pageRecorder.stop(); return; }
                const r = await fetch('/newmark-newmate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: JSON.stringify({ action: 'voice', active: false }) });
                const v = await r.json().catch(() => null);
                if (v) syncFromServer(v);
                return;
              }
              state.voice = { ...state.voice, phase: 'requesting', error: '' };
              emit();
              try {
                const statusRes = await fetch('/newmark-newmate/stt/status', { cache: 'no-store' });
                const statusBody = await statusRes.json().catch(() => null);
                if (!statusBody?.available) {
                  state.voice = { ...state.voice, active: false, phase: 'error', error: tr('DSH 原生语音识别（speechToText）未启用或未就绪', 'DSH native speech-to-text is unavailable', locale) };
                  emit();
                  return;
                }
                if (!statusBody.ready && statusBody.canPrepare) {
                  fetch('/newmark-newmate/stt/prepare', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: '{}' }).catch(() => {});
                }
                const r = await fetch('/newmark-newmate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' }, body: JSON.stringify({ action: 'voice', active: true }) });
                const v = await r.json().catch(() => null);
                if (!r.ok || !v?.ok) {
                  state.voice = { ...state.voice, active: false, phase: 'error', error: v?.error || tr('无法启动语音输入', 'Failed to start voice input', locale) };
                  emit();
                  return;
                }
                syncFromServer(v);
                if (v.globalVoice?.source === 'page') {
                  startPageFallbackRecorder(locale, statusBody);
                }
              } catch (err) {
                state.voice = { ...state.voice, active: false, phase: 'error', error: err?.message || String(err) };
                emit();
              }
            };
            return { state, syncFromServer, reportDraft, toggleVoice, voiceDraftWindowOpen, subscribe(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn); }, snapshot() { return { voice: { ...state.voice }, draft: { ...state.draft } }; } };
          })();

          function NewMatePanel() {
            const locale = useLocale();
            const [preview,setPreview]=React.useState(null),[previewExpanded,setPreviewExpanded]=React.useState(false),[previewSource,setPreviewSource]=React.useState(false);
            const previewRequest=React.useRef(0);
            React.useEffect(()=>{const open=e=>{const value=e.detail;if(!value?.file)return;setTodoOpen(false);setPreviewExpanded(false);setPreviewSource(false);setPreview(value);};window.addEventListener('newmark-newmate-preview',open);return()=>window.removeEventListener('newmark-newmate-preview',open);},[]);

            const [state, setState] = React.useState({ messages: [], tasks: [], threads:[], contextEpochs: [], settings:{companion:false,notifications:false} });
  const [answering,setAnswering]=React.useState(null);
            const [text, setText] = React.useState(() => globalVoiceController.snapshot().draft.text || '');
            // Files the user picked for the NEXT message. They are uploaded one by one (the bytes
            // go to /newmark-newmate/upload, never through the JSON action), and only the returned
            // attachment record travels with the 'chat' post, so the message stays small.
            const [files,setFiles]=React.useState([]),[uploading,setUploading]=React.useState(false);
            const fileInput=React.useRef(null);
            const [voiceState,setVoiceState]=React.useState(() => globalVoiceController.snapshot().voice);
            const voicePhase = voiceState.phase === 'recording' || voiceState.phase === 'transcribing' || voiceState.phase === 'requesting' ? voiceState.phase : 'idle';
            const [voiceSeconds,setVoiceSeconds]=React.useState(0);
            const lastDraftRevRef=React.useRef(globalVoiceController.snapshot().draft.rev);
            // IME composition is user-owned: never assign text from polling/voice while the
            // textarea is composing. Voice partials wait as one latest snapshot until compositionend
            // and are dropped if voice has ended meanwhile; ordinary typing never posts mid-composition.
            const composingRef=React.useRef(false);
            const pendingVoiceRef=React.useRef(null);
            const [error, setError] = React.useState('');
            const [sending, setSending] = React.useState(false);
            const [busy,setBusy]=React.useState(false),[settingsView,setSettingsView]=React.useState(window.__NEWMARK_NEWMATE_OPEN_SETTINGS__===true),[visibleCount,setVisibleCount]=React.useState(80),[awayFromBottom,setAwayFromBottom]=React.useState(false);

            const [todoOpen,setTodoOpen]=React.useState(false), [todoRepeat,setTodoRepeat]=React.useState('none'), [todoEvery,setTodoEvery]=React.useState(1), [todoDays,setTodoDays]=React.useState([]),[todoContent,setTodoContent]=React.useState(''),[todoTime,setTodoTime]=React.useState(''),[todoMode,setTodoMode]=React.useState('conversation');
            const [wechatOpen,setWechatOpen]=React.useState(false);
            const subtitle = state.settings.companion
              ? newMateGreeting(new Date(), locale)
              : tr('由 MemoryLab 记忆陪伴你', 'With you through MemoryLab memory', locale);
            const feed=React.useRef(null),feedContent=React.useRef(null),follow=React.useRef(true),anchorScroll=React.useRef(null),drafts=React.useRef(window.__NEWMARK_NEWMATE_DRAFTS__||= {}),revision=React.useRef(0);
            const readerClient=React.useRef(`newmate-page-${Math.random().toString(36).slice(2)}`),readerSequence=React.useRef(0);
            const sourceLookup=React.useMemo(()=>{
              const defaults=[
                {id:'proactive_self_activation',label:'主动自激活',labelEn:'Proactive Activation',kind:'automatic',displayInPage:false,aliases:['self_activation','forced_proactive','measurement','proactive','auto']},
                {id:'chat_input',label:'聊天输入',labelEn:'Chat Input',kind:'user',displayInPage:true,aliases:['page','web','chat','user_chat','ui']},
                {id:'wechat_clawbot',label:'微信 ClawBot',labelEn:'WeChat ClawBot',kind:'user',displayInPage:true,aliases:['wechat','clawbot','wechat-clawbot','wx']},
                {id:'dsh_conversation',label:'DSH 对话',labelEn:'DSH Conversation',kind:'user',displayInPage:true,aliases:['dsh','dsh_chat','dsh-chat','dsh_session','dsh-conversation','dsh_native']},
              ];
              const map=new Map(),aliases=new Map();
              for(const item of [...defaults,...(Array.isArray(state.messageSources?.sources)?state.messageSources.sources:[])]){
                if(!item?.id)continue;
                const id=String(item.id).toLowerCase();
                const entry={id,label:String(item.label||id),labelEn:String(item.labelEn||item.label||id),kind:item.kind||'user',displayInPage:typeof item.displayInPage==='boolean'?item.displayInPage:(item.kind!=='automatic')};
                map.set(id,entry);
                if(Array.isArray(item.aliases))for(const a of item.aliases){if(a)aliases.set(String(a).toLowerCase(),id);}
              }
              return{map,aliases};
            },[state.messageSources]);
            function resolveUserSourceBadge(message){
              if(!message||message.role!=='user')return null;
              const srcObj=message.source&&typeof message.source==='object'&&!Array.isArray(message.source)?message.source:null;
              let raw=srcObj?(srcObj.id??srcObj.channel??srcObj.source??''):message.source;
              if(!raw){
                if(Array.isArray(message.attachments)&&message.attachments.some(a=>a&&a.source==='wechat'))raw='wechat_clawbot';
                else return null;
              }
              const key=String(raw).trim().toLowerCase();
              if(!key)return null;
              const canonical=sourceLookup.map.has(key)?key:sourceLookup.aliases.get(key);
              if(canonical&&sourceLookup.map.has(canonical)){
                const entry=sourceLookup.map.get(canonical);
                if(entry.displayInPage===false||entry.kind==='automatic')return null;
                return{id:entry.id,label:locale==='en'?entry.labelEn:entry.label};
              }
              if(srcObj&&(srcObj.displayInPage===false||srcObj.kind==='automatic'))return null;
              const fallbackLabel=String(message.sourceLabel||(srcObj?srcObj.label:'')||'').trim()||key;
              return{id:key,label:fallbackLabel};
            }
            const threadId=state.activeThreadId||'default';
            const tasks=(state.tasks||[]).filter(t=>!t.threadId||t.threadId===threadId);
            const sortedMessages=[...(state.messages||[])].sort((a,b)=>(a.at||0)-(b.at||0));
            const epochDividers=(Array.isArray(state.contextEpochs)?state.contextEpochs:[]).filter(ep=>ep&&ep.at&&ep.reason&&ep.reason!=='migrated'&&ep.reason!=='initial').map(ep=>({_kind:'epoch',id:'epoch:'+ep.id,at:ep.at,epoch:ep}));
            const messageIds=new Set(sortedMessages.map(m=>m.id));
            const latestMessageAt=sortedMessages.length?(Number(sortedMessages[sortedMessages.length-1]?.at)||0):0;
            const latestEpochAt=epochDividers.length?(Number(epochDividers[epochDividers.length-1]?.at)||0):0;
            const latestNonFailedTaskAt=tasks.reduce((max,t)=>!['failed','interrupted'].includes(t.status)?Math.max(max,Number(t.created)||0):max,0);
            const abnormalTasks=tasks.filter(t=>!['measurement','self_activation','forced_proactive','model_self_activation'].includes(t.kind)&&['failed','interrupted'].includes(t.status)&&!messageIds.has(t.id));
            const taskNotices=abnormalTasks.map(t=>{
              const at=Number(t.finished)||Number(t.created)||0;
              const expired=latestMessageAt>at||latestEpochAt>at||latestNonFailedTaskAt>at||abnormalTasks.some(other=>other.id!==t.id&&((Number(other.finished)||Number(other.created)||0)>at));
              return {_kind:'task-notice',id:'task-notice:'+t.id,at,task:t,expired};
            });
            const kindOrder={message:0,'task-notice':1,epoch:2};
            const chronologicalItems=[
              ...sortedMessages.map(m=>({_kind:'message',id:m.id,at:m.at||0,message:m})),
              ...taskNotices,
              ...epochDividers,
            ].sort((a,b)=>(a.at||0)-(b.at||0)||((kindOrder[a._kind]??0)-(kindOrder[b._kind]??0)));
            const hiddenCount=Math.max(0,chronologicalItems.length-visibleCount);
            const visibleItems=hiddenCount>0?chronologicalItems.slice(-visibleCount):chronologicalItems;
            React.useEffect(()=>{
              window.__NEWMARK_NEWMATE_OPEN_SETTINGS__=false;
              let focusFrame;
              const open=e=>{
                const showSettings=e.detail?.settings===true;
                setSettingsView(showSettings);
                setTodoOpen(false);
                window.__NEWMARK_NEWMATE_OPEN_SETTINGS__=false;
                if(focusFrame!==undefined)cancelAnimationFrame(focusFrame);
                if(showSettings)return;
                scrollToBottom();
                focusFrame=requestAnimationFrame(()=>document.querySelector('.nm-composer textarea')?.focus({preventScroll:true}));
              };
              window.addEventListener('newmark-newmate-open-chat',open);
              return()=>{
                window.removeEventListener('newmark-newmate-open-chat',open);
                if(focusFrame!==undefined)cancelAnimationFrame(focusFrame);
              };
            },[]);
            const pending=tasks.some(t=>['pending','running'].includes(t.status));
            const hasDraft=Boolean(text.trim());
            const interruptId = state.agentLoop?.running ? state.agentLoop.runId
              : state.interaction?.running ? state.interaction.taskId : null;
            React.useEffect(() => {
              let first = null;
              function escape(event) {
                if (event.repeat || event.isComposing) return;
                if (event.key !== 'Escape' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
                  first = null;
                  return;
                }
                const at = performance.now();
                if (first === null || at - first > 500) { first = at; return; }
                first = null;
                event.preventDefault();
                event.stopPropagation();
                post({ action:'interrupt', id:interruptId }).catch(error => setError(error.message));
              }
              window.addEventListener('keydown', escape, {capture:true});
              return () => window.removeEventListener('keydown', escape, {capture:true});
            }, [interruptId]);
            React.useEffect(()=>{if(!threadId)return;const timer=setTimeout(()=>{fetch('/newmark-newmate',{method:'POST',headers:{'content-type':'application/json','x-newmark-newmate':'1'},body:JSON.stringify({action:'attention',id:threadId,editing:hasDraft,client:readerClient.current,sequence:++readerSequence.current})}).catch(()=>{});},250);return()=>clearTimeout(timer);},[threadId,hasDraft]);

            /** The three kinds of tool NewMate uses, as the short verb the page shows. */
            function toolAction(tool) {
              const name=String(tool||'');
              if (locale==='en') {
                if (/^memory_lab_/.test(name)||/^shortMemory_/.test(name)) return 'checking memory';
                if (name==='computer_use_fast'||name==='computer_use'||name==='screen_capture'||name==='cua'||name==='cua_run_code') return 'controlling desktop';
                if (name==='newmate_ask') return 'asking user';
                if (name==='newmate_shell') return 'running a command';
                return 'running tool';
              }
              if (/^memory_lab_/.test(name)||/^shortMemory_/.test(name)) return '查看记忆';
              if (name==='computer_use_fast'||name==='computer_use'||name==='screen_capture'||name==='cua'||name==='cua_run_code') return '控制电脑';
              if (name==='newmate_ask') return '询问用户';
              if (name==='newmate_shell') return '运行命令';
              return '调用工具';
            }
            /** The one-line live state of the agent loop, in the user-facing short form. */
            /** 微信通道的一句话状态；按钮文案只由连接状态决定。 */
            function loopStatusLine(loop, now = Date.now()) {
              if (!loop?.running) return tr('NewMate 正在回复 · 可继续输入引导', 'NewMate is replying · you can send guidance', locale);
              const phases=locale==='en'
                ? {starting:'Preparing',model:'Thinking',finishing:'Finishing',releasing:'Releasing desktop control'}
                : {starting:'正在准备',model:'正在思考',finishing:'正在收尾',releasing:'正在释放桌面接管'};
              const action=locale==='en'
                ? (loop.phase==='tool'&&loop.currentTool?(loop.currentTool==='newmate_search'?'Searching the web':'Running: '+toolAction(loop.currentTool)):(phases[loop.phase]||'Working'))
                : (loop.phase==='tool'&&loop.currentTool?(loop.currentTool==='newmate_search'?'正在进行搜索':'正在'+toolAction(loop.currentTool)):(phases[loop.phase]||'正在工作'));
              // Elapsed time is derived from the run's start with the LOCAL clock, not from the last polled snapshot:
              // a server elapsedMs only moves when the page polls, which is what made the seconds jump and accelerate.
              const elapsed=loop.startedAt?Math.max(0,now-loop.startedAt):Math.max(0,Number(loop.elapsedMs)||0);
              const seconds=Math.floor(elapsed/1000);
              const turnText=loop.turns?(locale==='en'?'Turn '+loop.turns:'第 '+loop.turns+' 轮'):'';
              return [action,turnText,seconds?seconds+'s':''].filter(Boolean).join(' · ');
            }
            /**
             * The status line owns its own 250 ms clock, so seconds tick smoothly even though the loop
             * snapshot is polled separately. Only this small subtree re-renders on a tick.
             */
            function LiveStatus({loop,question}) {
              const [now,setNow]=React.useState(()=>Date.now());
              React.useEffect(()=>{ if(!loop?.running) return undefined; const timer=setInterval(()=>setNow(Date.now()),250); return ()=>clearInterval(timer); },[loop?.running]);
              return h('p',{className:'nm-pending'+(loop?.running?' nm-live':''),role:'status'},question?tr('等你选择 · 第 '+(loop?.turns||1)+' 轮','Waiting for your choice · Turn '+(loop?.turns||1),locale):loopStatusLine(loop,now));
            }
            /**
             * The LATEST live state only: the current thought tail while the model is thinking, or
             * the tool that is running. The full activity history is deliberately not rendered: the
             * conversation shows user inputs, persisted replies, and this one live line, so the page
             * never grows a second, transient transcript beside the real conversation.
             */
            function renderLiveThought(loop) {
              if (!loop?.running||loop.phase==='tool') return null;
              const thought=typeof loop.thinking?.text==='string'?loop.thinking.text.trim():'';
              if (!thought) return null;
              return h('p',{className:'nm-live-thought',role:'status'},thought.length>600?'…'+thought.slice(-600):thought);
            }
            /**
             * The option question, drawn as Newmark's option block: the question, one button per
             * choice with its description, and a free-text field for an answer the choices do not
             * cover. The answer is POSTed back and resolves the blocked tool call, so the SAME run
             * continues with the user's choice; this is a presentation piece, not a second loop.
             */
            function renderQuestion(question) {
              if(!question) return null;
              const waiting=answering===question.id;
              const answer=payload=>{ if(waiting) return; setAnswering(question.id); setError(''); post({action:'answer-question',id:question.id,...payload}).catch(e=>setError(e.message)).finally(()=>setAnswering(null)); };
              return h('section',{className:'nm-question',role:question.approval?'dialog':'group','aria-modal':question.approval||undefined,'aria-label':tr('NewMate 询问','NewMate Question',locale)},
                h('p',{className:'nm-question-text'},question.question),
                ...(question.options||[]).map(option=>h('button',{key:option.label,type:'button',className:'nm-option',disabled:waiting,onClick:()=>answer({label:option.label})},
                  h('span',{className:'nm-option-label'},option.label),
                  option.description?h('span',{className:'nm-option-desc'},option.description):null)),
                question.allowsManual!==false&&h('form',{className:'nm-question-manual',onSubmit:e=>{e.preventDefault();const text=e.currentTarget.elements.answer.value.trim();if(text)answer({text});}},
                  h('input',{name:'answer',type:'text',maxLength:2000,placeholder:tr('或直接输入回答','Or enter an answer directly',locale),'aria-label':tr('直接输入回答','Enter an answer directly',locale)}),
                  h('button',{type:'submit',disabled:waiting},waiting?tr('提交中…','Submitting...',locale):tr('提交','Submit',locale))));
            }
            async function refresh() {
              const token=++revision.current;
              const response = await fetch('/newmark-newmate', { cache: 'no-store' });
              const value = await response.json(); if (!response.ok || !value.ok) throw Error(value.error || tr('读取失败','Failed to load')); if(token===revision.current){globalVoiceController.syncFromServer(value);setState(value);}
            }
            React.useEffect(() => { let disposed = false;
              const read = async () => { const token=++revision.current;try { const response = await fetch('/newmark-newmate', {cache:'no-store'}); const value = await response.json(); if (!disposed&&token===revision.current) { if (!response.ok || !value.ok) setError(value.error || tr('读取失败','Failed to load')); else { globalVoiceController.syncFromServer(value); setState(value); } } } catch(e) { if (!disposed) setError(e.message); } };
              read(); const timer = setInterval(read, 2000); return () => { disposed = true; clearInterval(timer); };
            }, [state.agentLoop?.running, locale]);
            React.useEffect(() => {
              if (!state.agentLoop?.running) return undefined;
              let disposed = false;
              const read = async () => { try { const response = await fetch('/newmark-newmate/loop', { cache: 'no-store' }); const value = await response.json(); if (!disposed && response.ok && value.ok) setState(current => ({ ...current, agentLoop: value.agentLoop, question: value.question !== undefined ? value.question : current.question })); } catch {} };
              read(); const timer = setInterval(read, 200); return () => { disposed = true; clearInterval(timer); };
            }, [state.agentLoop?.running]);
            function alignToBottom(){const node=feed.current;if(node?.clientHeight)node.scrollTop=node.scrollHeight;}
            function scrollToBottom(){follow.current=true;anchorScroll.current=null;setAwayFromBottom(false);alignToBottom();}
            function loadOlderHistory(){if(!hiddenCount||!feed.current)return;anchorScroll.current={scrollHeight:feed.current.scrollHeight,scrollTop:feed.current.scrollTop};setVisibleCount(c=>c+60);}
            function onFeedScroll(e){
              const node=e.currentTarget;
              if(!node.clientHeight||anchorScroll.current)return;
              const distance=node.scrollHeight-node.scrollTop-node.clientHeight;
              follow.current=distance<70;
              setAwayFromBottom(distance>160);
              if(!follow.current&&node.scrollTop<120&&hiddenCount>0)loadOlderHistory();
            }
            const useFeedLayoutEffect=React.useLayoutEffect||React.useEffect;
            useFeedLayoutEffect(()=>{if(!settingsView)scrollToBottom();},[threadId,settingsView]);
            useFeedLayoutEffect(()=>{
              const node=feed.current,anchor=anchorScroll.current;
              if(!node)return;
              if(anchor){
                node.scrollTop=anchor.scrollTop+(node.scrollHeight-anchor.scrollHeight);
                anchorScroll.current=null;
              }else if(follow.current)alignToBottom();
            },[visibleItems.length,visibleItems.at(-1)?.id,pending]);
            useFeedLayoutEffect(()=>{
              if(!feed.current||!feedContent.current||typeof ResizeObserver!=='function')return;
              const observer=new ResizeObserver(()=>{if(follow.current&&!anchorScroll.current)alignToBottom();});
              observer.observe(feed.current);
              observer.observe(feedContent.current);
              return()=>observer.disconnect();
            },[settingsView]);
            React.useEffect(()=>{
              if(lastDraftRevRef.current<0 && drafts.current[threadId]) setText(drafts.current[threadId]||'');
            },[threadId]);
            React.useEffect(()=>{
              const applySnap=snap=>{
                setVoiceState(snap.voice);
                if(snap.voice.phase==='error' && snap.voice.error) setError(snap.voice.error);
                if(snap.draft.rev>lastDraftRevRef.current){
                  const nextRev=snap.draft.rev;
                  const fromVoice=snap.draft.source==='voice';
                  const voiceOn=snap.voice.active===true||snap.voice.phase==='transcribing';
                  lastDraftRevRef.current=nextRev;
                  if(fromVoice&&!voiceOn){pendingVoiceRef.current=null;return;}
                  if(composingRef.current){
                    if(fromVoice)pendingVoiceRef.current=snap;
                    return;
                  }
                  pendingVoiceRef.current=null;
                  setText(snap.draft.text);
                  if(threadId) drafts.current[threadId]=snap.draft.text;
                }
              };
              pendingVoiceRef.current=null;
              applySnap(globalVoiceController.snapshot());
              return globalVoiceController.subscribe(applySnap);
            },[threadId]);
            React.useEffect(()=>{
              if(!voiceState.active){setVoiceSeconds(0);return undefined;}
              const update=()=>setVoiceSeconds(Math.max(0,Math.floor((Date.now()-(voiceState.startedAt||Date.now()))/1000)));
              update();
              const t=setInterval(update,250);
              return()=>clearInterval(t);
            },[voiceState.active,voiceState.startedAt]);
            React.useEffect(()=>{
              const publish=focused=>fetch('/newmark-newmate',{method:'POST',keepalive:true,headers:{'content-type':'application/json','x-newmark-newmate':'1'},body:JSON.stringify({action:focused?'read':'presence',id:threadId,focused,client:readerClient.current,sequence:++readerSequence.current})}).catch(()=>{});
              const mark=()=>publish(Boolean(!settingsView&&threadId&&document.visibilityState!=='hidden'&&document.hasFocus?.()));
              const blur=()=>publish(false);
              mark();window.addEventListener('focus',mark);window.addEventListener('blur',blur);document.addEventListener('visibilitychange',mark);
              const timer=setInterval(mark,5000);
              return()=>{clearInterval(timer);window.removeEventListener('focus',mark);window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',mark);publish(false);};
            },[threadId,settingsView]);
            function toggleVoiceInput() {
              setError('');
              return globalVoiceController.toggleVoice(locale);
            }
            async function post(input) { const r = await fetch('/newmark-newmate', { method:'POST', headers:{'content-type':'application/json','x-newmark-newmate':'1'}, body:JSON.stringify(input) }); const v = await r.json(); if (!r.ok || !v.ok) throw Error(v.error || tr('提交失败','Submit failed')); await refresh(); }
            async function act(input){if(busy)return;setBusy(true);setError('');try{await post(input);}catch(e){setError(e.message);}finally{setBusy(false);}}
            async function attach(list){const picked=[...(list||[])];if(!picked.length)return;setUploading(true);setError('');try{for(const item of picked){const response=await fetch('/newmark-newmate/upload',{method:'POST',headers:{'content-type':'application/octet-stream','x-newmark-newmate':'1','x-newmate-filename':encodeURIComponent(item.name||'file.bin')},body:item});const value=await response.json();if(!response.ok||!value.ok)throw Error(value.error||(tr('上传失败：','Upload failed: ')+(item.name||tr('文件','file'))));setFiles(current=>[...current,value.attachment].slice(0,8));}}catch(e){setError(e.message);}finally{setUploading(false);}}
            async function send(e){
              e?.preventDefault?.();
              if((!text.trim()&&!files.length)||sending||!threadId)return;
              const message=text,attached=files,optimisticId='opt:'+Date.now()+':'+Math.random().toString(36).slice(2),sentAt=Date.now();
              const optimisticMsg={id:optimisticId,threadId,role:'user',text:message,at:sentAt,source:'chat_input',...(attached.length?{attachments:attached}:{})};
              setSending(true);setError('');follow.current=true;setAwayFromBottom(false);
              if(drafts.current[threadId]===message){drafts.current[threadId]='';setText('');}
              globalVoiceController.reportDraft('', { immediate: false });
              setFiles([]);
              ++revision.current;
              setState(current=>({...current,messages:[...(current.messages||[]),optimisticMsg]}));
              try{
                const r=await fetch('/newmark-newmate',{method:'POST',headers:{'content-type':'application/json','x-newmark-newmate':'1'},body:JSON.stringify({action:'chat',text:message,threadId,attachments:attached.length?attached:undefined})});
                const v=await r.json();
                if(!r.ok||!v.ok)throw Error(v.error||tr('提交失败','Submit failed'));
                ++revision.current;
                setState(current=>{
                  const serverMsg=v.message||{...optimisticMsg,id:v.inputId||optimisticId,steerTaskId:v.id};
                  const existing=current.messages||[];
                  const replaced=existing.some(m=>m.id===serverMsg.id)?existing.filter(m=>m.id!==optimisticId):existing.map(m=>m.id===optimisticId?serverMsg:m);
                  const hasTask=v.id&&(current.tasks||[]).some(t=>t.id===v.id);
                  const nextTasks=v.id&&!hasTask?[...(current.tasks||[]),{id:v.id,threadId,kind:'chat',status:'pending',created:sentAt,prompt:message}]:(current.tasks||[]);
                  return {...current,messages:replaced,tasks:nextTasks};
                });
                refresh().catch(()=>{});
              }catch(err){
                ++revision.current;
                setState(current=>({...current,messages:(current.messages||[]).filter(m=>m.id!==optimisticId)}));
                drafts.current[threadId]=message;setText(message);setFiles(attached);
                setError(err.message);
              }finally{
                setSending(false);
              }
            }
            const toggle=h('button',{className:'nm-switch',role:'switch','aria-label':tr('陪伴开关','Companion switch',locale),'aria-checked':state.settings.companion===true,disabled:busy,onClick:()=>act({action:'settings',settings:{companion:!state.settings.companion}})},h('span',{className:'nm-switch-track','aria-hidden':true}),tr('陪伴','Companion',locale));
            const dateTag=locale==='en'?'en-US':'zh-CN';
            const formatMessageTime=at=>{const d=new Date(at||Date.now()),nowDate=new Date();const sameDay=d.getFullYear()===nowDate.getFullYear()&&d.getMonth()===nowDate.getMonth()&&d.getDate()===nowDate.getDate();if(sameDay)return d.toLocaleTimeString(dateTag,{hour:'2-digit',minute:'2-digit',hour12:false});return d.toLocaleString(dateTag,{...(d.getFullYear()!==nowDate.getFullYear()?{year:'numeric'}:{}),month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});};
            const formatTodoRepeat=(t)=>{
              if(!t?.repeat)return t?.repeatText||'';
              if(locale!=='en')return t.repeatText||tr('重复','Repeat',locale);
              const r=t.repeat,u=r.unit==='min'?(r.every===1?'minute':'minutes'):r.unit==='h'?(r.every===1?'hour':'hours'):(r.every===1?'day':'days');
              const names=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
              const days=Array.isArray(r.weekdays)&&r.weekdays.length?' · '+r.weekdays.map(d=>names[d-1]).join(', '):'';
              const clock=r.minuteOfDay!==undefined?' · '+String(Math.floor(r.minuteOfDay/60)).padStart(2,'0')+':'+String(r.minuteOfDay%60).padStart(2,'0'):'';
              return `Every ${r.every} ${u}${days}${clock}`;
            };
            const deferralText=deferred=>{
              if(!deferred)return '';
              if(locale!=='en')return deferred.reason||deferred.code||'';
              const enMap={companion_off:'Companion is off',newmate_running:'NewMate is running',newmate_busy:'NewMate queue is busy',queue_full:'Task queue is full',model_unavailable:'Model is not ready yet'};
              return enMap[deferred.code]||deferred.reason||deferred.code||'';
            };
            async function addTodo(e){e.preventDefault();if(busy)return;setBusy(true);setError('');try{const repeat=todoRepeat==='none'?undefined:{every:Math.max(1,Number(todoEvery)||1),unit:todoRepeat,weekdays:todoRepeat==='d'&&todoDays.length?todoDays:undefined};await post({action:'todo-add',activateAt:new Date(todoTime).toISOString(),content:todoContent,mode:todoMode,repeat});setTodoDays([]);setTodoContent('');setTodoTime('');}catch(e){setError(e.message);}finally{setBusy(false);}}
            function renderTodos(){if(!todoOpen)return null;const list=[...(state.todos||[])].map(t=>({...t,repeatLabel:formatTodoRepeat(t)})).sort((a,b)=>(a.status==='pending'?0:1)-(b.status==='pending'?0:1)||a.activateAt-b.activateAt),labels=locale==='en'?{pending:'Waiting for the right moment',activated:'Activated · Running',completed:'Completed',delivering:'Delivering',delivered:'Delivered',cancelled:'Cancelled',failed:'Incomplete'}:{pending:'等待合适时机',activated:'已激活 · 正在处理',completed:'已完成',delivering:'正在投递',delivered:'已投递',cancelled:'已取消',failed:'未完成'};const dayList=locale==='en'?['Mon','Tue','Wed','Thu','Fri','Sat','Sun']:['一','二','三','四','五','六','日'];return h('aside',{className:'nm-todo','aria-label':tr('toDoList 待办列表','toDoList',locale)},h('header',null,h('div',null,h('strong',null,'toDoList'),h('p',null,tr('在合适的时候，开始一轮对话。','Start a conversation when the moment is right.',locale))),h('button',{'aria-label':tr('关闭待办','Close to-dos',locale),onClick:()=>setTodoOpen(false)},'×')),h('div',{className:'nm-todo-scroll'},h('form',{className:'nm-todo-form',onSubmit:addTodo},h('label',null,tr('激活时间','Activation Time',locale),h('input',{type:'datetime-local',required:true,value:todoTime,'aria-label':tr('待办激活时间','To-do activation time',locale),onChange:e=>setTodoTime(e.target.value)})),h('label',null,tr('到期方式','When Due',locale),h('select',{value:todoMode,'aria-label':tr('待办到期方式','To-do due mode',locale),onChange:e=>setTodoMode(e.target.value)},h('option',{value:'conversation'},tr('激活 NewMate 对话','Activate NewMate conversation',locale)),h('option',{value:'reminder'},tr('仅发送原文提醒','Send plain reminder only',locale)))),h('label',null,tr('重复','Repeat',locale),h('select',{value:todoRepeat,'aria-label':tr('待办重复频率','To-do repeat frequency',locale),onChange:e=>setTodoRepeat(e.target.value)},h('option',{value:'none'},tr('不重复','Does not repeat',locale)),h('option',{value:'min'},tr('按分钟','Every N minutes',locale)),h('option',{value:'h'},tr('按小时','Every N hours',locale)),h('option',{value:'d'},tr('按天','Every N days',locale)))),todoRepeat!=='none'&&h('label',null,tr('每隔','Every',locale),h('input',{type:'number',min:1,max:10000,value:todoEvery,'aria-label':tr('重复间隔','Repeat interval',locale),onChange:e=>setTodoEvery(Number(e.target.value))})),todoRepeat==='d'&&h('div',{className:'nm-todo-days','aria-label':tr('重复工作日','Repeat weekdays',locale)},...dayList.map((name,i)=>h('label',{key:name},h('input',{type:'checkbox',checked:todoDays.includes(i+1),onChange:e=>setTodoDays(cur=>e.target.checked?[...new Set([...cur,i+1])].sort((a,b)=>a-b):cur.filter(d=>d!==i+1))}),locale==='en'?name:'周'+name))),h('label',null,tr('内容或委托','Content or Prompt',locale),h('textarea',{rows:3,required:true,maxLength:16000,value:todoContent,'aria-label':tr('待办发送内容','To-do content',locale),placeholder:tr('例如：该出发去见朋友了。','e.g. Time to head out to meet a friend.',locale),onChange:e=>setTodoContent(e.target.value)})),h('button',{type:'submit',className:'nm-send',disabled:busy||!todoTime||!todoContent.trim()},tr('添加待办','Add To-do',locale))),error&&h('p',{role:'alert',className:'nm-error'},error),h('p',{className:'nm-todo-hint'},tr('两种到期方式都只等「陪伴开启 + NewMate 自己空闲」，与 DSH 工作区会话无关；被挡下时这里写明原因。静默时段只静音气泡，不推迟到账。','Both modes only wait for "Companion on + NewMate idle", independent of DSH workspace sessions; blockers are shown here. Quiet hours mute bubbles only without delaying delivery.',locale)),h('div',{className:'nm-todo-list'},...list.map(t=>h('article',{key:t.id,className:'nm-todo-item','data-status':t.status},h('div',{className:'nm-todo-meta'},h('time',{dateTime:new Date(t.activateAt).toISOString()},new Date(t.activateAt).toLocaleString(dateTag,{hour12:false})),h('span',null,t.status==='pending'&&t.activateAt<=Date.now()?(t.deferred?tr('已到期 · ','Due · ',locale)+deferralText(t.deferred):tr('已到期 · 等待合适时机','Due · Waiting for the right moment',locale)):labels[t.status]||t.status)),h('small',null,t.mode==='conversation'?tr('激活 NewMate 对话','Activate NewMate conversation',locale):tr('原文提醒','Plain reminder',locale)),t.repeatLabel&&h('small',null,t.repeatLabel),h('p',null,t.content),t.error&&h('small',null,t.error),['pending','failed'].includes(t.status)&&h('button',{disabled:busy,onClick:()=>act({action:'todo-cancel',id:t.id})},tr('取消待办','Cancel To-do',locale)))),!list.length&&h('p',{className:'nm-todo-empty'},tr('还没有待办。把想记住的时间和事情放在这里。','No to-dos yet. Put times and tasks you want to remember here.',locale)))));}
            function renderPreview(){return preview?.file&&h('aside',{className:'nm-preview'+(previewExpanded?' expanded':''),'aria-label':tr('NewMate 原生文件预览','NewMate Native File Preview',locale)},h('header',null,h('strong',null,preview.title||tr('文件预览','File Preview',locale)),h('button',{onClick:()=>setPreviewExpanded(v=>!v)},previewExpanded?tr('收起','Collapse',locale):tr('展开','Expand',locale)),h('button',{onClick:()=>preview.reveal()},tr('定位文件','Reveal File',locale)),h('button',{'aria-label':tr('关闭预览','Close preview',locale),onClick:()=>setPreview(null)},'×')),h('div',{className:'nm-preview-path'},preview.file.path),h('div',{className:'nm-native-document'},h(NativeDocumentBoundary,{key:preview.file.path+preview.file.version,reveal:preview.reveal},h(NewMateNativeDocument,{file:preview.file,reveal:preview.reveal}))));}
            // The settings view is the SAME catalogue the plugin page renders — components,
            // model, companion, desktop size, update — mounted a second time. It is not a second
            // page: the sections come from CONFIG_SECTION_ORDER, so a control added to the bundle
            // appears here in the same commit, and one removed here is removed from the plugin
            // page too. Its companion surface is this panel's live state, which already polls the
            // route every two seconds; the rest comes from the same hook the plugin page uses.
            if(settingsView){
              return h(NewMateSettingsView,{state,act,busy,error:String(error||''),onBack:()=>setSettingsView(false)});
            }
            const welcomePrompts = locale === 'en'
              ? ["Let's organize today's plan", "Let's chat about what I've been thinking lately"]
              : ['一起梳理今天的计划','聊聊我最近的想法'];
            return h('section',{className:'nm-page','aria-label':tr('NewMate 聊天','NewMate Chat',locale)},h('style',null,NEWMATE_CHAT_CSS),
              h('main',{className:'nm-main'},h('header',{className:'nm-header'},h('div',{className:'nm-brand'},h('span',{className:'nm-brand-mark','aria-hidden':true},h('img',{src:'/newmark-newmate/avatar.png',alt:''})),h('div',{className:'nm-heading'},h('h2',null,'NewMate'),h('span',{className:'nm-subtitle'},subtitle))),h('div',{className:'nm-header-actions'},h('button',{'aria-label':tr('打开 toDoList 待办','Open toDoList',locale),onClick:()=>{setPreview(null);setTodoOpen(v=>!v);}},tr('待办','To-dos',locale)),h('button',{className:'nm-refresh-btn','aria-label':tr('刷新上下文并全量扫掠记忆','Refresh context and sweep memory',locale),disabled:busy||state.contextRefresh?.running,onClick:()=>act({action:'refresh-context'})},state.contextRefresh?.running?tr('刷新中…','Refreshing...',locale):tr('刷新','Refresh',locale)),toggle,h('button',{'aria-label':tr('Newmark 插件设置','Newmark Plugin Settings',locale),onClick:()=>setSettingsView(true)},tr('设置','Settings',locale)))),
                h('div',{className:'nm-feed',ref:feed,role:'log','aria-live':'polite',onScroll:onFeedScroll},
                  h('div',{ref:feedContent,style:{display:'flow-root'}},
                  hiddenCount>0&&h('div',{className:'nm-load-older'},h('button',{type:'button',onClick:loadOlderHistory},tr('查看更早记录（还有 '+hiddenCount+' 条）','View earlier history ('+hiddenCount+' more)',locale))),
                  !visibleItems.length?h('div',{className:'nm-welcome'},h('div',{className:'nm-welcome-mark','aria-hidden':true},h('img',{src:'/newmark-newmate/avatar.png',alt:'',style:{width:40,height:40,objectFit:'contain',transform:'scale(1.65)'}})),h('h3',null,tr('今天想聊些什么？','What would you like to talk about today?',locale)),h('p',null,tr('聊聊最近的想法，梳理接下来的计划。\n我会带着你的记忆，慢慢了解你。',"Chat about recent thoughts or organize what's next.\nI'll get to know you gradually with your memory.",locale)),h('div',{className:'nm-prompts'},...welcomePrompts.map(prompt=>h('button',{key:prompt,onClick:()=>{setText(prompt);drafts.current[threadId]=prompt;globalVoiceController.reportDraft(prompt,{immediate:true});}},prompt)))):
                  visibleItems.map(entry=>entry._kind==='epoch'?h('div',{key:entry.id,className:'nm-epoch-divider',role:'separator'},h('span',null,tr('上下文已刷新 · 全量记忆已更新 · ','Context refreshed · Full memory updated · ',locale)+formatMessageTime(entry.at))):entry._kind==='task-notice'?(entry.expired?h('div',{key:entry.id,className:'nm-task-notice expired',role:'note'},h('span',null,tr('此轮回复未完成 · ','Reply did not finish · ',locale)+formatMessageTime(entry.at))):(()=>{const rawErr=String(entry.task?.error||'').trim();const shortErr=rawErr.length>140?rawErr.slice(0,140)+'…':rawErr;return h('div',{key:entry.id,className:'nm-task-notice current',role:'note'},h('span',null,(shortErr?tr('此轮回复未完成','Reply did not finish',locale)+tr('：',': ',locale)+shortErr:tr('此轮回复未完成','Reply did not finish',locale))+' · '+formatMessageTime(entry.at)));})()):(()=>{const m=entry.message,userSource=m.role==='user'?resolveUserSourceBadge(m):null;return h('article',{key:m.id,className:`nm-message ${m.role==='user'?'user':'assistant'}${m.interim?' interim':''}`},h('div',{className:'nm-message-label'},m.role!=='user'&&h('span',{className:'nm-avatar','aria-hidden':true},h('img',{src:'/newmark-newmate/avatar.png',alt:'',style:{width:24,height:24,objectFit:'contain',transform:'scale(1.65)'}})),m.role==='user'?null:'NewMate',userSource&&h('span',{className:'nm-source','data-source':userSource.id},userSource.label),m.proactive&&h('span',{className:'nm-proactive'},tr('主动消息','Proactive',locale)),m.interim&&h('span',{className:'nm-proactive'},tr('进行中','In progress',locale)),h('time',{dateTime:new Date(m.at).toISOString()},formatMessageTime(m.at))),h('div',{className:'nm-message-body'},m.role==='assistant'?h(NewMateReply,{message:m}):h(React.Fragment,null,(Array.isArray(m.attachments)?m.attachments:[]).map(a=>h('span',{key:a.id,className:'nm-attach'},'📎 '+a.name,h('span',{className:'nm-attach-size'},Math.max(1,Math.round((a.bytes||0)/1024))+' KB'))),m.text)));})()),
                  state.contextRefresh?.running&&h('p',{className:'nm-refresh-banner',role:'status'},tr('正在全量扫掠记忆并重新注入上下文…','Sweeping full memory and re-injecting context...',locale)),
                  pending&&h(LiveStatus,{loop:state.agentLoop,question:state.question}),renderLiveThought(state.agentLoop),!state.question?.approval&&renderQuestion(state.question))),
                h('div',{className:'nm-composer-wrap'},awayFromBottom&&visibleItems.length>0&&h('button',{type:'button',className:'nm-scroll-bottom','aria-label':tr('回到底部','Back to bottom',locale),title:tr('回到底部','Back to bottom',locale),onClick:scrollToBottom},h('svg',{width:13,height:13,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M8 3v10'}),h('path',{d:'M3.5 8.5L8 13l4.5-4.5'})),h('span',null,tr('回到底部','Back to bottom',locale))),error&&h('p',{role:'alert',className:'nm-error'},error),h('form',{className:'nm-composer',onSubmit:send},h('input',{type:'file',multiple:true,ref:fileInput,style:{display:'none'},'aria-hidden':true,onChange:e=>{const picked=[...(e.target.files||[])];e.target.value='';attach(picked);}}),files.length?h('div',{className:'nm-attachments','aria-label':tr('本条消息的附件','Attachments for this message',locale)},...files.map(f=>h('span',{key:f.id,className:'nm-attach'},'📎 '+f.name,h('span',{className:'nm-attach-size'},Math.max(1,Math.round((f.bytes||0)/1024))+' KB'),h('button',{type:'button','aria-label':tr('移除附件 ','Remove attachment ',locale)+f.name,onClick:()=>setFiles(current=>current.filter(x=>x.id!==f.id))},'×')))):null,h('textarea',{value:text,rows:2,maxLength:16000,'aria-label':tr('给 NewMate 的消息','Message to NewMate',locale),placeholder:threadId?(state.interaction?.running?tr('补充要求，直接引导当前回复…','Add details to guide the current reply...',locale):tr('和 NewMate 聊聊…','Chat with NewMate...',locale)):tr('新建一段对话，开始聊聊…','Start a new conversation...',locale),disabled:!threadId,onCompositionStart:()=>{composingRef.current=true;},onCompositionEnd:e=>{composingRef.current=false;const v=e.currentTarget.value;const pending=pendingVoiceRef.current;pendingVoiceRef.current=null;if(pending&&globalVoiceController.voiceDraftWindowOpen()){lastDraftRevRef.current=pending.draft.rev;setText(pending.draft.text);if(threadId)drafts.current[threadId]=pending.draft.text;return;}setText(v);drafts.current[threadId]=v;globalVoiceController.reportDraft(v);},onChange:e=>{const v=e.currentTarget.value;setText(v);drafts.current[threadId]=v;if(!composingRef.current)globalVoiceController.reportDraft(v);},onKeyDown:e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent?.isComposing){e.preventDefault();send();}}}),h('div',{className:'nm-composer-row'},h('div',{className:'nm-composer-tools'},h('button',{type:'button',className:'nm-attach-btn','aria-label':tr('上传文件给 NewMate','Upload files to NewMate',locale),disabled:sending||uploading||!threadId,onClick:()=>fileInput.current?.click()},uploading?tr('上传中…','Uploading...',locale):tr('📎 上传文件','📎 Upload File',locale)),h('button',{type:'button',className:'nm-voice-btn'+(voicePhase==='recording'?' recording':voicePhase!=='idle'?' busy':''),'aria-label':voicePhase==='recording'?tr('停止语音输入','Stop voice input',locale):voicePhase==='transcribing'?tr('转写中…','Transcribing...',locale):voicePhase==='requesting'?tr('准备中…','Starting...',locale):tr('语音输入','Voice input',locale),title:voicePhase==='recording'?tr('停止语音输入 ','Stop voice input ',locale)+Math.floor(voiceSeconds/60)+':'+String(voiceSeconds%60).padStart(2,'0'):voicePhase==='transcribing'?tr('转写中…','Transcribing...',locale):voicePhase==='requesting'?tr('准备中…','Starting...',locale):tr('语音输入','Voice input',locale),'aria-pressed':voicePhase==='recording',disabled:sending||!threadId||voicePhase==='requesting'||voicePhase==='transcribing',onClick:toggleVoiceInput},h('svg',{width:14,height:14,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:2,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('rect',{x:9,y:2,width:6,height:12,rx:3}),h('path',{d:'M5 10a7 7 0 0 0 14 0'}),h('line',{x1:12,y1:17,x2:12,y2:22}),h('line',{x1:8,y1:22,x2:16,y2:22})))),h('span',{className:'nm-composer-hint'},state.interaction?.running?tr('Enter 加入引导 · Shift + Enter 换行','Enter to guide · Shift + Enter for newline',locale):tr('Enter 发送 · Shift + Enter 换行','Enter to send · Shift + Enter for newline',locale)),h('button',{type:'submit',className:'nm-send',disabled:sending||!threadId||(!text.trim()&&!files.length)},sending?tr('发送中…','Sending...',locale):state.interaction?.running?tr('引导','Guide',locale):tr('发送','Send',locale)))))),
                renderTodos(),renderPreview(),state.question?.approval&&h('div',{className:'nm-cu-approval'},renderQuestion(state.question)));
          }

          ctx.effect(()=>{
            if(typeof MutationObserver!=='function'||!document.body?.appendChild)return()=>{};
            let disposed=false,last='',busy=false;const sync=async()=>{if(disposed||busy)return;busy=true;try{const probe=document.createElement('span');probe.style.cssText='position:fixed;visibility:hidden;background:var(--dsw-alias-bg-base)';document.body.appendChild(probe);const color=getComputedStyle(probe).backgroundColor;probe.remove();const rgb=color.match(/[\d.]+/g)?.slice(0,3).map(Number);const dark=rgb?.length===3?rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722<128:matchMedia('(prefers-color-scheme:dark)').matches;const scheme=dark?'dark':'light';if(document.documentElement.style.getPropertyValue('--nm-color-scheme')!==scheme)document.documentElement.style.setProperty('--nm-color-scheme',scheme);if(String(dark)!==last){const r=await fetch('/newmark-newmate',{method:'POST',headers:{'content-type':'application/json','x-newmark-newmate':'1'},body:JSON.stringify({action:'theme',dark})});if(r.ok&&!disposed)last=String(dark);}}catch{}finally{busy=false;}};const observer=new MutationObserver(sync);observer.observe(document.documentElement,{attributes:true});observer.observe(document.body,{attributes:true});const timer=setInterval(sync,3000);sync();return()=>{disposed=true;observer.disconnect();clearInterval(timer);};
          },'newmate-bubble-theme');
          ctx.effect(()=>{
            let disposed=false,lastId=null,polling=false,ticks=0;
            const open=async(threadId,page)=>{const layout=ctx.get?.('layout')||ctx.layout;if(!layout?.selectPanel)return false;window.__NEWMARK_NEWMATE_OPEN_SETTINGS__=page==='settings';layout.selectPanel('newmate');window.dispatchEvent(new CustomEvent('newmark-newmate-open-chat',{detail:{settings:page==='settings'}}));return true;};
            const read=async()=>{if(disposed||polling)return;polling=true;try{
              const r=await fetch('/newmark-newmate/events',{cache:'no-store'});if(!r.ok)return;const value=await r.json(),id=value.openChat?.id;
              globalVoiceController.syncFromServer(value);
              if(lastId===null){lastId='';if(!id||Date.now()-Date.parse(value.openChat.at||'')>15000)lastId=id||'';}
              if(id&&id!==lastId&&await open(value.openChat.threadId,value.openChat.page))lastId=id;
            }catch{}finally{polling=false;}};
            read();window.addEventListener?.('focus',read);window.document?.addEventListener?.('visibilitychange',read);const timer=setInterval(()=>{ticks=(ticks+1)%3;if(ticks===0||globalVoiceController.state.voice.active||globalVoiceController.state.voice.phase==='transcribing')read();},250);timer.unref?.();return()=>{disposed=true;clearInterval(timer);window.removeEventListener?.('focus',read);window.document?.removeEventListener?.('visibilitychange',read);};
          },'newmate-pet-navigation');
          ctx.effect(() => {
            let releases = [];
            const update = (enabled) => {
              if (enabled && !releases.length) releases = [
                ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name:'sidebar.panellist',id:'newmate',order:21,label:()=> 'NewMate'}, NewMateIcon)),
                ctx.slots.inject('main', () => ctx.slots.register({name:'main',key:'newmate'}, NewMatePanel)),
              ];
              if (!enabled) { for (const release of releases) release?.(); releases = []; }
            };
            const changed = event => { if(event.detail?.key === 'newMate') update(event.detail.mounted === true); };
            update(switches.newMate);
            window.addEventListener?.('newmark-component-change', changed);
            let disposed=false;
            fetch('/newmark-core/components',{cache:'no-store'}).then(async response=>{const value=await response.json();if(!disposed&&response.ok&&Array.isArray(value.components)){const row=value.components.find(row=>row.name==='newMate');if(row)update(row.mounted===true);}}).catch(()=>{});
            return () => { disposed=true;window.removeEventListener?.('newmark-component-change', changed); update(false); };
          }, 'newmate-client-seats');
        }

        /* ============================================================================
         * The configuration format.
         *
         * Every configuration surface this bundle owns is ONE composition of the parts
         * below. Two mounts use it — the plugin page's own seat (plugins.bundle.config)
         * and the NewMate settings view — and they render the same catalogue in the same
         * order, so a control cannot exist on one of them and be missing from the other:
         *
         *   ConfigPage       the page frame: heading, subtitle, hero actions, sections
         *   ConfigSection    a titled group, carrying data-config-section=<id>
         *   ConfigCard       one bordered surface: category, title, copy, body, footer
         *   ConfigRow        one component: name, role, state, note, one action
         *   ConfigField      one labelled control, with its hint
         *   ConfigNote       one line of state — plain, warning or error
         *   ConfigSwitch     the one toggle shape (role=switch, aria-checked)
         *   ConfigSelect     a select built from an options list
         *   ConfigNumber     a number input with its unit
         *   ConfigButton     DSH's own Button when the shell carries it, otherwise an
         *                    equivalent with the same props and the same tokens
         *
         * The rule the format holds: a control is declared ONCE. Adding a field to a
         * section puts it on both mounts in the same edit; removing it takes it off both.
         * That property is what the two pages being locked to each other means — it is a
         * fact about the catalogue, not about two blocks of markup that agree by hand
         * until the next edit.
         *
         * Styling is --dsw-* tokens only: no literal colour, no !important, and every
         * selector of this format is namespaced nmc-, so a rule of another plugin still
         * wins by cascade order. The single exception is the shell-row suppression in
         * PLUGIN_ROWS_CSS below, which the plugin mount renders and the other does not.
         * ========================================================================== */
        const CONFIG_CSS = `
    /* The seat gives the width; this page never assumes the viewport equals its available space.
       DSH 0.4's UnifiedPluginDetail is a 960px two-column grid: minmax(0,1fr) + a 260px rail with
       a 64px column gap, so the embedded config seat is ~636px, not the ~905px the old page was
       measured in. After 740px the host collapses the rail and the seat can widen again. Making
       .nmc-page an inline-size container lets every reflow below follow the space it truly gets,
       in either the plugin seat or the NewMate pane. width:100% + min-width:0 also keeps a flex or
       grid parent from sizing to our intrinsic content. */
    .nmc-page{display:flex;flex-direction:column;gap:22px;width:100%;max-width:1060px;min-width:0;margin:0 auto;padding:2px 0 28px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);box-sizing:border-box;container:nmc-page / inline-size}
    .nmc-page *,.nmc-page *::before,.nmc-page *::after{box-sizing:border-box}
    .nmc-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;padding:4px 0 18px;border-bottom:1px solid var(--dsw-alias-border-l1)}
    .nmc-hero-copy{display:grid;gap:5px;min-width:0}
    .nmc-title{margin:0;font:var(--dsw-font-l-20);letter-spacing:-.01em}
    .nmc-subtitle{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);text-wrap:pretty}
    .nmc-hero-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:0 0 auto}
    .nmc-hero-mark{display:grid;place-items:center;width:42px;height:42px;border-radius:13px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);flex:0 0 auto}
    .nmc-mark{font:var(--dsw-font-l-20);color:var(--dsw-alias-label-primary)}
    .nmc-section{display:grid;gap:12px;min-width:0}
    .nmc-section-head{display:grid;gap:4px;min-width:0}
    .nmc-section-title{margin:0;font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary)}
    .nmc-section-note{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);text-wrap:pretty}
    /* Mobile-first, then two columns only when this page itself has >=550px. The old fixed
       two columns assumed a ~820px stage; inside DSH 0.4's 636px seat the sidebar left only
       ~392px, turning each component into a 191px tower. A single card still spans the row. */
    .nmc-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
    .nmc-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:stretch;min-width:0}
    .nmc-stack{display:grid;gap:12px;min-width:0}
    /* The identity and its state/action sit on the first line; role and note span the rest
       of the card. The action is explicitly wrapped in ConfigRow (.nmc-row-action) so it
       owns a named area instead of relying on grid auto-placement. */
    .nmc-row{display:grid;grid-template-columns:8px minmax(0,1fr) auto auto;grid-template-areas:"dot name state action" "dot role role role" "dot note note note";align-items:start;gap:3px 10px;min-width:0;padding:14px;min-height:0;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);transition:border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-row:hover{border-color:var(--dsw-alias-border-l2)}
    .nmc-dot{grid-area:dot;width:8px;height:8px;margin-top:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary);box-shadow:0 0 0 3px var(--dsw-alias-interactive-bg-hover)}
    .nmc-dot-on{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 18%,transparent)}
    .nmc-dot-pending{background:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 18%,transparent)}
    .nmc-row-name{grid-area:name;font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary)}
    .nmc-row-role{grid-area:role;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;text-wrap:pretty}
    /* align-self:start, not center: the row's cells are top-aligned, and a centred pill sat
       26 px below its own button (measured) — two labels for one state on two different
       lines. Both sit on the name line, at every row height. */
    .nmc-row-state{grid-area:state;align-self:start;justify-self:end;font:var(--dsw-font-xxxs-strong-11);line-height:16px;color:var(--dsw-alias-label-secondary);padding:3px 8px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);white-space:nowrap;margin-top:0}
    .nmc-row-action{grid-area:action;align-self:start;justify-self:end;display:inline-flex;align-items:center;min-width:0}
    .nmc-row-note{grid-area:note;font:var(--dsw-font-xxxs-11);line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;text-wrap:pretty}
    .nmc-card{display:flex;flex-direction:column;gap:12px;min-width:0;padding:20px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);transition:border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-card:hover{border-color:var(--dsw-alias-border-l2)}
    .nmc-card-warn{border-color:var(--dsw-alias-state-warn-primary)}
    .nmc-card-category{font:var(--dsw-font-xxxs-strong-11);letter-spacing:.08em;color:var(--dsw-alias-label-tertiary)}
    .nmc-card-title{margin:0;font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary)}
    .nmc-card-copy{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);text-wrap:pretty}
    .nmc-card .newmate-size-control{width:100%;max-width:480px;padding:0}
    .nmc-card .newmate-size-heading{margin-bottom:14px}
    .nmc-card-foot{margin-top:auto;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1);font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
    .nmc-field{display:grid;gap:7px;min-width:0}
    .nmc-field-label{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
    .nmc-field-control{display:flex;align-items:center;gap:8px;min-width:0}
    .nmc-field-inline{grid-template-columns:auto minmax(0,1fr);align-items:center;gap:8px 14px}
    .nmc-field-inline .nmc-field-hint{grid-column:1 / -1}
    .nmc-field-hint{margin:0;font:var(--dsw-font-xxxs-11);line-height:16px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
    .nmc-row-fields{display:grid;gap:14px;margin-top:2px;min-width:0}
    .nmc-note{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;text-wrap:pretty}
    .nmc-note-warn{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-warn-primary);overflow-wrap:anywhere}
    .nmc-note-error{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
    .nmc-rule{margin:3px 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}
    /* A compact control, not a full-row bar: justify-self keeps the pill at its content width
       in the grid and flex parents alike. Checked state warms only the surface, with the
       success colour carried by the theme token in both themes. */
    .nmc-switch{display:inline-flex;align-items:center;justify-self:start;align-self:start;gap:9px;min-height:34px;padding:5px 12px 5px 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-strong-12);cursor:pointer;white-space:nowrap;transition:border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out),background var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-switch:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
    .nmc-switch:disabled{opacity:.45;cursor:default}
    .nmc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
    .nmc-switch-track{position:relative;width:30px;height:18px;border-radius:999px;background:var(--dsw-alias-interactive-bg-active);transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-primary);transition:transform var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-switch[aria-checked="true"] .nmc-switch-track{background:var(--dsw-alias-state-success-primary)}
    .nmc-switch[aria-checked="true"] .nmc-switch-knob{transform:translateX(12px)}
    .nmc-switch[aria-checked="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 38%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,var(--dsw-alias-bg-layer-2))}
    .nmc-select{min-width:0;flex:1 1 auto;min-height:34px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);transition:border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-select:disabled{opacity:.55;cursor:default}
    .nmc-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .nmc-number{width:88px;min-height:34px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;transition:border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-number:disabled{opacity:.55;cursor:default}
    .nmc-number:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .nmc-unit{font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary)}
    .nmc-action{min-height:34px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-strong-12);cursor:pointer;white-space:nowrap;transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out),border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}
    .nmc-action:disabled{opacity:.45;cursor:default}
    .nmc-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
    .nmc-action-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:transparent}
    .nmc-action-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
    .nmc-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
    /* The NewMate mount's shell. The plugin page arrives inside the plugin manager's own
       scrolling page; the NewMate panel has none, so without this the page was the direct child
       of a pane that sizes to content. Same padding as the settings page it replaces. */
    .nmc-mount{box-sizing:border-box;height:100%;min-height:0;min-width:0;width:100%;overflow-y:auto;overflow-x:hidden;padding:24px}
    .nmc-shell{display:grid;grid-template-columns:220px minmax(0,1fr);gap:20px;align-items:start;min-width:0}
    .nmc-nav{display:grid;gap:6px;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);min-width:0;position:sticky;top:8px}
    .nmc-nav-group{display:grid;gap:3px}
    .nmc-page .nmc-nav-l1{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:7px 9px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-strong-12);cursor:pointer;text-align:left;transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out),color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-page .nmc-nav-l1:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .nmc-page .nmc-nav-l1[data-active="true"]{color:var(--dsw-alias-label-primary)}
    .nmc-page .nmc-nav-l1:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .nmc-nav-l1-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .nmc-nav-chevron{font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);flex:0 0 auto}
    .nmc-nav-l2-list{list-style:none;margin:0;padding:0 0 4px 10px;display:grid;gap:2px}
    .nmc-page .nmc-nav-l2{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer;text-align:left;transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out),color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-page .nmc-nav-l2:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .nmc-page .nmc-nav-l2[aria-current="page"]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-strong-12)}
    .nmc-page .nmc-nav-l2:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .nmc-nav-badge{padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary);white-space:nowrap;flex:0 0 auto}
    .nmc-stage{display:grid;gap:14px;min-width:0}
    .nmc-stage-head{display:grid;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
    .nmc-crumb{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
    .nmc-crumb-sep{color:var(--dsw-alias-label-tertiary)}
    .nmc-page .nmc-crumb-link{padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer}
    .nmc-page .nmc-crumb-link:hover{color:var(--dsw-alias-label-primary)}
    .nmc-page .nmc-crumb-link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
    .nmc-crumb-current{font:var(--dsw-font-xxs-strong-12);color:var(--dsw-alias-label-primary)}
    .nmc-subtabs{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    .nmc-page .nmc-subtab{min-height:28px;padding:0 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);cursor:pointer;white-space:nowrap;transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out),border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out),color var(--ds-transition-duration-fast) var(--ds-ease-in-out)}
    .nmc-page .nmc-subtab:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
    .nmc-page .nmc-subtab[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-active);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-strong-12)}
    .nmc-page .nmc-subtab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .nmc-select:hover:not(:disabled),.nmc-number:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
    /* DSH 0.4's plugin seat sits beside the host's own hero and rail. The page therefore stops
       repeating a second full-size hero: this mount becomes a slim brand/toolbar, its four
       domains become a horizontal strip, and the stage subtabs alone choose the leaf. The
       NewMate mount keeps its vertical rail and full masthead above. Same controls, same
       catalogue order, same selection state; only the chrome responds to the host's frame. */
    .nmc-page[data-nmc-mount="plugin"]{gap:16px;padding:2px 0 24px}
    .nmc-page[data-nmc-mount="plugin"] .nmc-hero{align-items:center;gap:16px;padding:2px 0 14px}
    .nmc-page[data-nmc-mount="plugin"] .nmc-hero-copy{gap:3px}
    .nmc-page[data-nmc-mount="plugin"] .nmc-title{font:var(--dsw-font-s-strong-14);letter-spacing:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-subtitle{color:var(--dsw-alias-label-tertiary)}
    .nmc-page[data-nmc-mount="plugin"] .nmc-hero-mark{display:none}
    .nmc-page[data-nmc-mount="plugin"] .nmc-shell{display:flex;flex-direction:column;align-items:stretch;gap:14px;width:100%;min-width:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-nav{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;width:100%;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);position:static}
    .nmc-page[data-nmc-mount="plugin"] .nmc-nav-group{display:block;min-width:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-nav-l1{flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;min-height:36px;padding:8px 9px;border-radius:10px;color:var(--dsw-alias-label-secondary);text-align:center}
    .nmc-page[data-nmc-mount="plugin"] .nmc-nav-l1[data-active="true"]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}
    .nmc-nav-l1-summary{display:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxxs-11);line-height:16px;color:var(--dsw-alias-label-tertiary)}
    .nmc-page[data-nmc-mount="plugin"] .nmc-nav-l1[data-active="true"] .nmc-nav-l1-summary{color:var(--dsw-alias-label-secondary)}
    .nmc-page[data-nmc-mount="plugin"] .nmc-stage{gap:12px;min-width:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-stage-head{gap:10px;padding-bottom:0;border-bottom:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-section{gap:10px}
    .nmc-page[data-nmc-mount="plugin"] .nmc-section-head{gap:0}
    .nmc-page[data-nmc-mount="plugin"] .nmc-section-title{display:none}
    .nmc-page[data-nmc-mount="plugin"] .nmc-section-note{color:var(--dsw-alias-label-secondary)}
    @container nmc-page (min-width:550px){
      .nmc-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
    }
    @container nmc-page (min-width:600px){
      .nmc-page[data-nmc-mount="plugin"] .nmc-nav-l1{align-items:flex-start;gap:1px;padding:9px 12px;text-align:left}
      .nmc-page[data-nmc-mount="plugin"] .nmc-nav-l1-summary{display:block}
    }
    @container nmc-page (max-width:720px){
      .nmc-shell{grid-template-columns:minmax(0,1fr);gap:14px}
      .nmc-nav{position:static;padding:8px}
      .nmc-title{font:var(--dsw-font-m-18)}
      .nmc-row{padding:13px}
    }
    @container nmc-page (max-width:540px){
      .nmc-page[data-nmc-mount="plugin"] .nmc-hero{flex-direction:column;align-items:flex-start;gap:10px}
    }
    @container nmc-page (max-width:520px){
      .nmc-field-inline{grid-template-columns:minmax(0,1fr);gap:7px}
      .nmc-field-inline .nmc-field-hint{grid-column:auto}
    }
    @container nmc-page (max-width:340px){
      .nmc-page[data-nmc-mount="plugin"] .nmc-subtitle{font:var(--dsw-font-xxxs-11);line-height:16px}
      .nmc-page[data-nmc-mount="plugin"] .nmc-nav{grid-template-columns:repeat(2,minmax(0,1fr))}
    }
`;
        /**
         * The shell's own component rows, which this bundle's page replaces.
         *
         * The plugin page has no slot for suppressing them: that section is rendered
         * unconditionally from the bundle's row list, and the hidden slots filter the plugin
         * LIST page, not a bundle's page.
         *
         * An adjacent-sibling rule was tried first and did not work, which means the slot
         * renders the panel inside a wrapper and the rows section is not its sibling. So
         * this rule is unscoped instead, and its scoping comes from which mount renders the
         * tag: suppressRows below is passed by the plugin mount alone, never by the NewMate
         * settings view, so the rule is in the DOM only while the page that needs it is.
         *
         * THE ONE UNSCOPED SELECTOR IN THIS PACKAGE, declared rather than hidden: the
         * data-plugin-rows ATTRIBUTE is not a namespace, so another plugin that put the same
         * attribute on its own element would be styled by it. That cannot happen on the
         * bundle page as the shell renders it today (one bundle per page, and the attribute
         * is the shell's own for its row section). The gate keeps a list of exactly this
         * exception, so a SECOND unscoped selector fails rather than joining it quietly.
         *
         * The panel above replaces what it hides: it names the components and carries their
         * switches, which those rows cannot do.
         */
        const PLUGIN_ROWS_CSS = '[data-plugin-rows] { display: none; }';

        /* ------------------------------------------------------------------ the parts --- */

        /**
         * One button, in whichever of its two forms the shell supports.
         *
         * DSH's own Button carries the shell's exact button tokens, so it is preferred; a
         * shell without the primitives still gets a button, styled from the same tokens, so
         * this format never has to be re-styled for a missing module. Both forms take the
         * same props, so a call site names the role rather than the implementation.
         */
        function ConfigButton({ variant, size, onClick, disabled, title, children }) {
          const kind = variant || 'outline';
          if (typeof UpdateButton === 'function') {
            return h(UpdateButton, { variant: kind, size, onClick, disabled, title }, children);
          }
          return h('button', {
            type: 'button',
            className: kind === 'primary' ? 'nmc-action nmc-action-primary' : 'nmc-action',
            onClick, disabled, title,
          }, children);
        }

        /** The page frame every configuration surface is rendered inside. */
        function ConfigPage({ title, subtitle, mark, actions, navigation, stageHead, sections, suppressRows, mount }) {
          const body = Array.isArray(sections) ? sections.filter(Boolean) : [];
          return h('section', { className: 'nmc-page', 'aria-label': title, 'data-nmc-mount': mount === 'plugin' ? 'plugin' : 'newmate' },
            h('style', null, CONFIG_CSS + NEWMATE_SLIDER_CSS + (suppressRows ? PLUGIN_ROWS_CSS : '')),
            h('header', { className: 'nmc-hero' },
              h('div', { className: 'nmc-hero-copy' },
                h('h2', { className: 'nmc-title' }, title),
                subtitle ? h('p', { className: 'nmc-subtitle' }, subtitle) : null),
              h('div', { className: 'nmc-hero-actions' },
                ...(Array.isArray(actions) ? actions.filter(Boolean) : []),
                mark ? h('div', { className: 'nmc-hero-mark', 'aria-hidden': true }, mark) : null)),
            navigation
              ? h('div', { className: 'nmc-shell' },
                  navigation,
                  h('div', { className: 'nmc-stage' }, stageHead || null, ...body))
              : h(React.Fragment, null, stageHead || null, ...body));
        }

        /** One titled group. The id is the section's identity in the catalogue, not decoration. */
        function ConfigSection({ id, title, note, children }) {
          return h('section', { className: 'nmc-section', 'data-config-section': id, 'aria-label': title },
            h('div', { className: 'nmc-section-head' },
              h('h3', { className: 'nmc-section-title' }, title),
              note ? h('p', { className: 'nmc-section-note' }, note) : null),
            children);
        }

        /** One bordered surface with its own category, title, copy and footer. */
        function ConfigCard({ category, title, description, footer, tone, children }) {
          return h('section', { className: 'nmc-card' + (tone === 'warn' ? ' nmc-card-warn' : ''), 'aria-label': title },
            category ? h('span', { className: 'nmc-card-category' }, category) : null,
            title ? h('h4', { className: 'nmc-card-title' }, title) : null,
            description ? h('p', { className: 'nmc-card-copy' }, description) : null,
            children,
            footer ? h('div', { className: 'nmc-card-foot' }, footer) : null);
        }

        /**
         * One component: what it is called, what it does, what state it is in, and the one
         * action that changes that state. `state` is the Host's answer rendered in words;
         * `note` is the detail that identifies it.
         */
        function ConfigRow({ name, role, state, note, action, on, pending }) {
          return h('li', { className: 'nmc-row' },
            h('span', { className: pending ? 'nmc-dot nmc-dot-pending' : on ? 'nmc-dot nmc-dot-on' : 'nmc-dot', 'aria-hidden': true }),
            h('span', { className: 'nmc-row-name' }, name),
            h('span', { className: 'nmc-row-role' }, role),
            state ? h('span', { className: 'nmc-row-state' }, state) : null,
            h('span', { className: 'nmc-row-note' }, note),
            action ? h('span', { className: 'nmc-row-action' }, action) : null);
        }

        /** One labelled control. `inline` puts the label beside it instead of above. */
        function ConfigField({ id, label, hint, control, inline }) {
          return h('div', { className: 'nmc-field' + (inline ? ' nmc-field-inline' : '') },
            h('label', { className: 'nmc-field-label', htmlFor: id }, label),
            h('div', { className: 'nmc-field-control' }, control),
            hint ? h('p', { className: 'nmc-field-hint' }, hint) : null);
        }

        /** One line of state. `tone` is what it means, not how it is coloured. */
        function ConfigNote({ tone, children }) {
          const kind = tone === 'warn' ? 'nmc-note-warn' : tone === 'error' ? 'nmc-note-error' : 'nmc-note';
          return h('p', { className: kind, role: tone === 'error' ? 'alert' : undefined }, children);
        }

        /** The one toggle shape: a switch role, its track, and its label. */
        function ConfigSwitch({ id, label, checked, disabled, onChange }) {
          return h('button', {
            id, type: 'button', role: 'switch', className: 'nmc-switch',
            'aria-checked': checked === true, 'aria-label': label, disabled,
            onClick: () => onChange?.(checked !== true),
          },
            h('span', { className: 'nmc-switch-track', 'aria-hidden': true }, h('span', { className: 'nmc-switch-knob' })),
            h('span', { className: 'nmc-switch-label' }, label));
        }

        /** A select over an explicit option list; `groups` renders optgroups instead. */
        function ConfigSelect({ id, label, value, options, groups, onChange, disabled }) {
          const flat = Array.isArray(options) ? options : [];
          const nested = Array.isArray(groups) ? groups : [];
          return h('select', {
            id, className: 'nmc-select', value: value === undefined ? '' : value,
            'aria-label': label, disabled,
            onChange: event => onChange?.(event.target.value),
          },
            ...flat.map(option => h('option', { key: String(option.value), value: option.value, disabled: option.disabled === true }, option.label)),
            ...nested.map(group => h('optgroup', { key: group.id, label: group.label },
              ...(group.options || []).map(option => h('option', { key: String(option.value), value: option.value, disabled: option.disabled === true }, option.label)))));
        }

        /** A number field with the unit read out beside it and its own hint. */
        function ConfigNumber({ id, label, value, min, max, step, unit, hint, onChange, disabled }) {
          return h(ConfigField, {
            id, label, hint,
            control: h(React.Fragment, null,
              h('input', {
                id, type: 'number', className: 'nmc-number', value,
                min, max, step, disabled, 'aria-label': label,
                onChange: event => onChange?.(Number(event.target.value)),
              }),
              unit ? h('span', { className: 'nmc-unit' }, unit) : null),
          });
        }
        /* -------------------------------------------------------- the components list --- */

        /**
         * The components this bundle composes, named as their products — one list, read by
         * the components section on every mount. `mounted` and `absent` are the words the row
         * says when the Host reports the component running or not; a component whose note
         * needs a live fact (the lease, the snapshot root) supplies it through `note`.
         */
        const CONFIG_COMPONENTS = [
          { key: 'core', name: 'Newmark Core', role: '共享用户存储与页面快照', roleEn: 'Shared user store and page snapshot', switchable: false },
          { key: 'memoryLab', name: 'MemoryLab', role: '持久记忆、9 个 memory_lab_* 工具与侧边栏视图', roleEn: 'Durable memory, nine memory_lab_* tools, and sidebar view', switchable: true, mounted: 'store mounted', absent: 'not loaded' },
          { key: 'computerUse', name: 'ComputerUse', role: '虚拟桌面控制与桌面端兜底', roleEn: 'Virtual desktop controls and desktop fallback', switchable: true },
          { key: 'agentApi', name: 'Agent API', role: '标准化的 Agent 调用接口：信封、错误分级、只读状态与 agent run', roleEn: 'Standardized Agent API: envelope, error tiers, read-only status, and agent run', switchable: true, mounted: 'interface mounted', absent: 'not loaded' },
          { key: 'newMate', name: 'NewMate', role: 'MemoryLab 驱动的陪伴内核、持久任务与低成本文件测量', roleEn: 'MemoryLab-driven companion kernel, persistent tasks, and low-cost file watch', switchable: true, mounted: 'kernel mounted', absent: 'not loaded' },
          { key: 'heartBeat', name: 'heartBeat', role: 'DSH 全局重启与重启后向当前对话 / NewMate 投递任务', roleEn: 'Global DSH restart and post-restart delivery to the active conversation / NewMate', switchable: true, mounted: 'restart delivery mounted', absent: 'not loaded' },
        ];

        /**
         * The components section.
         *
         * Everything the row says is the Host's answer, never the click: `applied[key]` is the
         * receipt of the last switch, the note prefers the Host's own `detail` over the row's
         * prose, and a failed switch prints the status, the error code and the detail together —
         * showing one of them has already cost a diagnosis round.
         */
        function ConfigComponents({ model }) {
          const locale = useLocale();
          const rows = CONFIG_COMPONENTS.map(entry => {
            const answer = model.applied[entry.key];
            const answered = answer && answer.ok === true && typeof answer.mounted === 'boolean';
            // `on` is null until something has answered: the page snapshot may be absent and the
            // route may not have replied yet, and a row that renders that as 已禁用 tells the user
            // five running components are off. The measured case: opening the page showed
            // 已禁用 / not loaded for all five rows, then 已启用 a moment later.
            const on = answered ? answer.mounted : model.on(entry.key);
            const unknown = on === null || on === undefined;
            const failed = Boolean(answer && answer.ok === false);
            const note = failed
              ? [answer.httpStatus ? 'HTTP ' + answer.httpStatus : null, answer.error ? String(answer.error) : null, answer.detail ? String(answer.detail) : null].filter(Boolean).join(' · ') || 'failed'
              : answered && answer.detail ? String(answer.detail) : unknown ? '' : model.note(entry.key, on === true);
            return h(ConfigRow, {
              key: entry.key,
              name: entry.name,
              role: tr(entry.role, entry.roleEn || entry.role, locale),
              on: on === true,
              pending: unknown,
              state: locale === 'en'
                ? (failed ? 'Toggle failed' : unknown ? 'Loading…' : on ? 'Enabled' : 'Disabled')
                : (failed ? '切换失败' : unknown ? '读取中…' : on ? '已启用' : '已禁用'),
              note,
              action: entry.switchable
                ? h(ConfigButton, {
                    variant: on === true ? 'outline' : 'primary',
                    disabled: model.pending === entry.key || unknown,
                    onClick: () => model.toggle(entry.key, on !== true),
                  }, model.pending === entry.key ? '…' : on ? tr('禁用', 'Disable', locale) : tr('启用', 'Enable', locale))
                : null,
            });
          });
          return h('ul', { className: 'nmc-list' }, ...rows);
        }

        /* --------------------------------------------------------------- the model card --- */

        /**
         * The authorised model.
         *
         * Four states are kept apart on purpose: not read yet, nothing authorised, authorised
         * and listed, authorised and GONE. The last two must never look alike — a stale
         * selection that reads as fine fails at run time with the provider's own error, which
         * is the expensive way to learn it. The control shows the Host's answer and never a
         * click, and an authorised model that is no longer offered stays selected and labelled
         * rather than falling back to some other model's name.
         */
        function ConfigModelCard({ model }) {
          const locale = useLocale();
          const state = model.state;
          const chosen = state && state.selected ? state.selected.provider + '\u0000' + state.selected.model : '';
          const groups = state && Array.isArray(state.groups) ? state.groups : [];
          const offered = groups.some(group => (group.models || []).some(entry => entry.provider + '\u0000' + entry.id === chosen));
          const options = [];
          if (chosen && !offered) options.push({ value: chosen, label: state.selected.provider + ' / ' + state.selected.model + tr(' —— 不在当前可用列表中', ' — not in current available list', locale) });
          if (chosen && !offered) options.unshift({ value: '', label: tr('— 请重新选择 —', '— Please choose another —', locale), disabled: true });
          const grouped = groups.map(group => ({
            id: group.id,
            label: group.name || group.id,
            options: (group.models || []).map(entry => ({
              value: entry.provider + '\u0000' + entry.id,
              label: entry.name && entry.name !== entry.id ? entry.name + ' (' + entry.id + ')' : entry.id,
            })),
          }));
          const empty = state && state.ok === true && (state.models || []).length === 0 && (state.failures || []).length === 0;
          return h(ConfigCard, {
            title: tr('准用模型', 'Approved Model', locale),
            footer: model.error ? h(ConfigNote, { tone: 'warn' }, model.error) : null,
          },
            h(ConfigNote, { tone: state !== null && state.selectedListed === false ? 'warn' : 'plain' },
              state === null
                ? tr('读取中…', 'Loading…', locale)
                : state.selected
                  ? tr('已准用：', 'Approved: ', locale) + state.selected.provider + ' / ' + state.selected.model
                  : tr('尚未准用任何模型 —— agent-api 会以 model_not_selected 拒绝运行，不会替用户选择', 'No model approved yet — agent-api will refuse runs with model_not_selected rather than choosing one automatically', locale)),
            state !== null && state.selected && state.selectedListed === false
              ? h(ConfigNote, { tone: 'warn' }, tr('⚠ 已准用的模型当前不在 DSH 的可用列表中：provider 已移除、凭据失效或模型已下线。运行会在开始前被拒绝（model_unavailable），请重新准用一个。', '⚠ The approved model is currently absent from DSH available models: provider removed, credentials invalid, or model retired. Runs will be refused before start (model_unavailable); please approve another model.', locale))
              : null,
            state !== null && state.selected && state.selectedListed === null
              ? h(ConfigNote, { tone: 'warn' }, tr('该模型所属的 provider 这次未能枚举，因此它是否仍可用未经验证（不是「已失去」）：运行会照常尝试，若 provider 真的不在，失败会带 provider 自己的报错。', 'The provider for this model failed to enumerate this time, so availability is unverified (not necessarily lost): runs will still attempt it and surface the provider error if absent.', locale))
              : null,
            state === null ? null : state.ok !== true
              ? h(ConfigNote, { tone: 'warn' }, tr('无法读取 DSH 的可用模型列表：' + (state.detail || state.error || 'unknown') + '。模型选择不可用；上面的组件开关不受影响。', 'Unable to read DSH available models: ' + (state.detail || state.error || 'unknown') + '. Model selection is unavailable; component switches above are unaffected.', locale))
              : h(ConfigField, {
                  id: 'nmc-model', label: tr('模型', 'Model', locale), inline: true,
                  control: h(React.Fragment, null,
                    h(ConfigSelect, {
                      id: 'nmc-model', label: tr('准用模型', 'Approved Model', locale), value: chosen,
                      options: chosen ? options : [{ value: '', label: tr('— 尚未准用 —', '— Not approved —', locale) }, ...options],
                      groups: grouped,
                      disabled: model.busy || !model.loaded || state.editable === false,
                      onChange: value => { const parts = String(value || '').split('\u0000'); model.save(parts[0], parts[1]); },
                    }),
                    model.busy ? h('span', { className: 'nmc-unit' }, tr('写入中…', 'Saving…', locale)) : null),
                }),
            state?.selected && (state.reasoning?.efforts?.length || state.reasoningEffort)
              ? h(ConfigField, {
                  id: 'nmc-effort', label: tr('思考档位', 'Reasoning effort', locale), inline: true,
                  control: h(ConfigSelect, {
                    id: 'nmc-effort', label: tr('思考档位', 'Reasoning effort', locale),
                    value: state.reasoningEffort || '',
                    options: [
                      { value: '', label: tr('模型默认', 'Model default', locale) + (state.reasoning?.defaultEffort ? ' · ' + state.reasoning.defaultEffort : '') },
                      ...(state.reasoning?.efforts || []).map(e => ({ value: e.id, label: e.name || e.id })),
                      ...(state.reasoningEffort && !state.reasoning?.efforts?.some(e => e.id === state.reasoningEffort)
                        ? [{value: state.reasoningEffort, label: state.reasoningEffort + tr('（未验证）', ' (unverified)', locale)}] : []),
                    ],
                    disabled: model.busy || !model.loaded || state.editable === false,
                    onChange: value => model.save(state.selected.provider, state.selected.model, value),
                  }),
                }) : null,
            state !== null && Array.isArray(state.failures) && state.failures.length > 0
              ? h(ConfigNote, null, tr('provider 枚举失败：', 'Provider enumeration failed: ', locale) + state.failures.map(failure => (failure.id || failure.name) + ': ' + failure.message).join(' · '))
              : null,
            empty ? h(ConfigNote, null, tr('DSH 当前没有列出任何可用模型。', 'DSH currently lists no available models.', locale)) : null,
            state !== null && state.defaultSelection
              ? h(ConfigNote, null, tr(
                  'DSH 的默认模型是 ' + state.defaultSelection.provider + ' / ' + state.defaultSelection.model + '（仅供参考；本 bundle 只用上面准用的模型，未准用时拒绝运行）。',
                  'DSH default model is ' + state.defaultSelection.provider + ' / ' + state.defaultSelection.model + ' (reference only; this bundle only uses the approved model above and refuses to run when unapproved).',
                  locale,
                ))
              : null,
            state !== null && state.editable === false
              ? h(ConfigNote, null, tr('此 profile 的配置编辑器不可用，因此这个选择无法写入 profile patch；开关不受影响。', 'The profile config editor is unavailable, so this selection cannot be written to the profile patch; switches are unaffected.', locale))
              : null);
        }

        /* ----------------------------------------------------------- the companion cards --- */

        /**
         * Quiet hours are half-hour slots, and the value is MINUTES from midnight.
         *
         * The user asked for half-hour granularity (静默时间段设置调整为半小时一段) and for a switch that turns
         * the window off (静默区间开关). The host stores minutes on a 30-minute grid; a state written before
         * 0.3.91 holds whole hours, and quietMinutes() reads that shape the same way the host migrates it, so
         * the page shows the window that is actually in force even before the host rewrites it.
         */
        const quietMinutes = (value, fallback) => {
          const number = Number(value);
          if (!Number.isFinite(number)) return fallback;
          if (Number.isInteger(number) && number >= 0 && number <= 23) return number * 60;
          if (Number.isInteger(number) && number >= 0 && number <= 1410 && number % 30 === 0) return number;
          return fallback;
        };
        const quietOptions = Array.from({ length: 48 }, (_, slot) => {
          const minutes = slot * 30;
          return { value: minutes, label: String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0') };
        });

        /** Proactive companion toggles, pace selector, and temporary 8h snooze. */
        function ConfigProactiveCard({ model }) {
          const locale = useLocale();
          const settings = model.settings || {};
          const watch = model.watch || {};
          const busy = model.busy === true;
          const save = patch => model.save(patch);
          return h(ConfigCard, {
            title: tr('主动陪伴', 'Proactive Companion', locale),
            description: tr('两页写的是同一份设置：开关与频率修改后立即生效。', 'Both pages edit the same settings: switches and pace take effect immediately.', locale),
          },
            h('div', { className: 'nmc-row-fields' },
              h(ConfigSwitch, {
                id: 'nmc-initiative', label: tr('允许主动陪伴', 'Allow proactive companion', locale),
                checked: settings.initiative !== false, disabled: busy,
                onChange: value => save({ initiative: value }),
              }),
              h(ConfigNote, null, tr('不用你先开口，也会在合适的空隙聊聊；没有具体内容时保持沉默。', 'May check in at natural pauses without waiting for you first; stays silent when there is nothing concrete to say.', locale)),
              h(ConfigField, {
                id: 'nmc-pace', label: tr('主动性', 'Initiative', locale), inline: true,
                control: h(ConfigSelect, {
                  id: 'nmc-pace', label: tr('主动性', 'Initiative', locale), value: settings.pace || 'balanced', disabled: busy,
                  options: [
                    { value: 'quiet', label: tr('低 · 更少打扰', 'Low · Less frequent', locale) },
                    { value: 'balanced', label: tr('中 · 均衡', 'Medium · Balanced', locale) },
                    { value: 'active', label: tr('高 · 更主动', 'High · More proactive', locale) },
                  ],
                  onChange: value => save({ pace: value }),
                }),
              }),
              h(ConfigNote, null, tr(
                '主动性同时决定触发阈值（当前 ' + (watch.threshold ?? 0.6) + '）和安静时间的权重；同时按低 / 中 / 高频率分别每 24 / 12 / 4 小时独立强制触发一次主动对话（不消耗阈值余量，受静默时段与免打扰管控）。',
                'Initiative controls both the trigger threshold (currently ' + (watch.threshold ?? 0.6) + ') and quiet-hour weighting, plus an independent forced check-in every 24 / 12 / 4 hours for Low / Medium / High pace (does not spend threshold budget; respects quiet hours and Do Not Disturb).',
                locale,
              )),
              h('div', { className: 'nmc-actions' },
                h(ConfigButton, { variant: 'outline', disabled: busy, onClick: () => save({ snoozeUntil: Date.now() + 8 * 3600000 }) }, tr('暂停主动陪伴 8 小时', 'Pause proactive companion for 8h', locale)),
                (settings.snoozeUntil || 0) > Date.now()
                  ? h(ConfigButton, { variant: 'outline', disabled: busy, onClick: () => save({ snoozeUntil: 0 }) }, tr('恢复主动陪伴', 'Resume proactive companion', locale))
                  : null)),
            model.error ? h(ConfigNote, { tone: 'error' }, model.error) : null);
        }

        /** Quiet-hour window in half-hour Beijing-time slots. */
        function ConfigQuietCard({ model }) {
          const locale = useLocale();
          const settings = model.settings || {};
          const busy = model.busy === true;
          const save = patch => model.save(patch);
          return h(ConfigCard, {
            title: tr('静默时段', 'Quiet Hours', locale),
            description: tr('在设定的北京时间区间内暂停所有主动消息与主动检查。', 'Pause all proactive messages and checks during the configured Beijing-time window.', locale),
          },
            h('div', { className: 'nmc-row-fields' },
              h(ConfigSwitch, {
                id: 'nmc-quiet-enabled', label: tr('启用静默区间', 'Enable quiet window', locale),
                checked: settings.quietEnabled !== false, disabled: busy,
                onChange: value => save({ quietEnabled: value }),
              }),
              h(ConfigNote, null, tr('开启时，下面这段时间既不主动发消息也不做主动检查；关闭后静默区间整段失效，起止时间仍会保留。', 'When enabled, neither proactive messages nor checks run during this window; when disabled, the entire window is inactive while your start and end times remain saved.', locale)),
              h(ConfigField, {
                label: tr('静默区间（北京时间，半小时一段）', 'Quiet window (Beijing time, 30-min steps)', locale), inline: true,
                control: h(React.Fragment, null,
                  h(ConfigSelect, { id: 'nmc-quiet-start', label: tr('静默开始时间', 'Quiet start time', locale), value: quietMinutes(settings.quietStart, 23 * 60), options: quietOptions, disabled: busy || settings.quietEnabled === false, onChange: value => save({ quietStart: Number(value) }) }),
                  h('span', { className: 'nmc-unit' }, tr('至', 'to', locale)),
                  h(ConfigSelect, { id: 'nmc-quiet-end', label: tr('静默结束时间', 'Quiet end time', locale), value: quietMinutes(settings.quietEnd, 8 * 60), options: quietOptions, disabled: busy || settings.quietEnabled === false, onChange: value => save({ quietEnd: Number(value) }) })),
              }),
              h(ConfigNote, null, tr(
                '跨零点自动换行（例如 23:30 至 08:00）；起止取同一时刻表示不设静默。' + (settings.quietEnabled === false ? ' 当前静默区间已关闭。' : ''),
                'Wraps across midnight automatically (e.g., 23:30 to 08:00); matching start and end times disable quiet hours.' + (settings.quietEnabled === false ? ' Quiet window is currently off.' : ''),
                locale,
              ))),
            model.error ? h(ConfigNote, { tone: 'error' }, model.error) : null);
        }

        /** Workspace file-change monitor toggles and interval configuration. */
        function ConfigWatchCard({ model }) {
          const locale = useLocale();
          const settings = model.settings || {};
          const busy = model.busy === true;
          const save = patch => model.save(patch);
          return h(ConfigCard, {
            title: tr('工作区监控', 'Workspace Watch', locale),
            description: tr('对比间隔从下一轮开始生效，不会打断正在进行的那一轮。', 'Interval changes apply from the next cycle without interrupting an active pass.', locale),
          },
            h('div', { className: 'nmc-row-fields' },
              h(ConfigSwitch, {
                id: 'nmc-watch', label: tr('对比工作区文件变动', 'Compare workspace file changes', locale),
                checked: settings.watchEnabled !== false, disabled: busy,
                onChange: value => save({ watchEnabled: value }),
              }),
              h(ConfigNote, null, tr('启动时对比一次，之后按间隔重复；只比较文件数量、名称与最新修改时间，不读取文件内容。', 'Compares once on startup and repeats on schedule; only checks file counts, names, and modification times without reading file contents.', locale)),
              h(ConfigNumber, {
                id: 'nmc-watch-interval', label: tr('对比间隔', 'Check interval', locale), unit: tr('分钟', 'min', locale),
                value: settings.watchIntervalMinutes ?? 30, min: 5, max: 1440, step: 5, disabled: busy,
                hint: tr('范围 5–1440。', 'Range 5–1440.', locale),
                onChange: value => save({ watchIntervalMinutes: Number(value) }),
              }),
              h(ConfigNote, null, tr('扫描深度与 DSH 自建改动权重保留默认值（3 层 / 0.1 倍）：深度可在插件配置里调整，权重是固定默认值，两页都不再提供开关。', 'Scan depth and DSH self-edit weight keep defaults (depth 3 / 0.1x): depth can be tuned in plugin config while weight is fixed and not exposed on either page.', locale))),
            model.error ? h(ConfigNote, { tone: 'error' }, model.error) : null);
        }

        /** WeChat ClawBot channel pairing, QR modal, and connection status. */
        function ConfigWechatCard({ model }) {
          const locale = useLocale();
          const wechat = model.wechat || {};
          const busy = model.busy === true;
          const [qrOpen, setQrOpen] = React.useState(false);
          // While the QR window is open the card keeps asking, because the code arrives from
          // WeChat after the connect call returns. The NewMate mount needs no such poll: the
          // page behind it already reads the same route every two seconds.
          React.useEffect(() => {
            if (!qrOpen) return undefined;
            const timer = setInterval(() => { try { model.refresh?.(); } catch {} }, 1500);
            return () => clearInterval(timer);
          }, [qrOpen]);
          return h(ConfigCard, {
            title: tr('微信 ClawBot', 'WeChat ClawBot', locale),
            description: tr('绑定手机微信后，微信消息与页面聊天共用同一会话，并清晰标注来源。', 'After pairing WeChat, mobile messages share the same NewMate conversation with clear source labels.', locale),
          },
            h('div', { className: 'nmc-row-fields' },
              h('div', { className: 'nmc-actions' },
                h('span', { className: 'nmc-field-label' }, tr('微信 ClawBot', 'WeChat ClawBot', locale)),
                h('span', { className: 'nmc-unit' }, wechatPhaseText(wechat, locale)),
                h(ConfigButton, {
                  variant: wechat.connected ? 'outline' : 'primary', disabled: busy,
                  onClick: async () => { try { await model.connectWechat?.(); } finally { setQrOpen(true); } },
                }, wechat.connected ? tr('重新连接', 'Reconnect', locale) : tr('发起连接', 'Connect', locale))),
              h(ConfigNote, null, wechatHint(wechat, locale))),
            model.error ? h(ConfigNote, { tone: 'error' }, model.error) : null,
            qrOpen && UpdateModal ? h(UpdateModal, {
              open: true, title: tr('连接微信 ClawBot', 'Connect WeChat ClawBot', locale), closeLabel: tr('取消', 'Cancel', locale),
              onClose: () => setQrOpen(false),
              description: wechat.connected
                ? tr('已连接。关闭这个窗口即可，无需再扫码。', 'Connected. You can close this window without scanning again.', locale)
                : wechat.waiting
                  ? tr('用手机微信扫描下面的二维码：我 → 设置 → 插件 → 微信 ClawBot → 扫描二维码。绑定成功后这里会自动变成已连接。', 'Scan the QR code below in mobile WeChat: Me → Settings → Plugins → WeChat ClawBot → Scan QR Code. Status updates automatically once paired.', locale)
                  : tr('正在向微信申请二维码…', 'Requesting QR code from WeChat…', locale),
              footer: h(React.Fragment, null,
                h(ConfigButton, { variant: 'outline', onClick: () => model.connectWechat?.() }, tr('重新生成二维码', 'Regenerate QR Code', locale)),
                h(ConfigButton, { variant: 'primary', onClick: () => setQrOpen(false) }, wechat.connected ? tr('完成', 'Done', locale) : tr('关闭', 'Close', locale))),
            }, wechat.qr && wechat.qr.image
              ? h('div', { style: { display: 'flex', justifyContent: 'center', padding: 12, background: 'var(--dsw-alias-bg-base)', borderRadius: 12, width: 'fit-content', margin: '4px auto 0' } },
                  h('img', { src: wechat.qr.image, alt: tr('微信 ClawBot 绑定二维码', 'WeChat ClawBot pairing QR code', locale), width: 260, height: 260, style: { display: 'block', imageRendering: 'pixelated' } }))
              : h('p', { className: 'nmc-note', style: { textAlign: 'center', minHeight: 120, display: 'flex', alignItems: 'center', justifyContent: 'center' } }, tr('正在向微信申请二维码…', 'Requesting QR code from WeChat…', locale))) : null);
        }
        /* ------------------------------------------------------------- the desktop card --- */

        /** The desktop pet's size: the same control the pet's own menu renders. */
        function ConfigDesktopCard({ model }) {
          const locale = useLocale();
          return h(ConfigCard, {
            title: 'NewMate',
            description: tr('显示大小在此调整并自动保存；桌宠右键可弹出快捷胶囊输入框，回车发送、Shift+回车换行。', 'Adjust display size here with auto-save; right-click the desktop pet for the quick capsule input (Enter to send, Shift+Enter for newline).', locale),
            footer: model.error ? null : tr('默认 100% · 自动保存，启动时恢复上次大小', 'Default 100% · Auto-saved and restored on startup', locale),
          },
            h(NewMateSizeControl, {
              value: model.scale === null || model.scale === undefined ? 1 : model.scale,
              onChange: model.save,
              disabled: model.scale === null || model.scale === undefined,
              title: tr('显示大小', 'Display Size', locale),
            }),
            model.error ? h(ConfigNote, { tone: 'error' }, model.error) : null);
        }

        /* -------------------------------------------------------------- the update card --- */

        /**
         * The bundle's own update, from this page only.
         *
         * The check asks the Host's update route, compares the installed version with npm's
         * latest, asks the user through the shell's own confirmation modal, then installs the
         * named tarball and restarts through the restart helper. A downgrade is refused rather
         * than performed: an older official release is not an update.
         */
        /**
         * One line about the last startup check, in the receipt's own terms.
         *
         * This line is the whole answer to "did the silent update work?". A feature that installs
         * without telling anyone has to leave evidence somewhere, or "it updated quietly" and "it
         * never ran" are the same observation. The evidence is the receipt under
         * `<root>/core/auto-update.json`, and it is surfaced HERE — inside 版本管理, only when the
         * user opens this page — rather than as a notice, which is what 不通知 rules out.
         */
        function autoUpdateLine(state, locale = getLocale()) {
          if (!state || typeof state !== 'object' || !state.outcome) return '';
          const at = typeof state.checkedAt === 'string'
            ? state.checkedAt.replace('T', ' ').replace(/\..*$/, '').slice(0, 16)
            : '';
          const words = {
            installed: () => tr(
              '已安装 ' + (state.from || '?') + (state.to ? ' → ' + state.to : '') +
              (state.pendingRestart === false ? '' : '，重启 DSH 后生效'),
              'Installed ' + (state.from || '?') + (state.to ? ' → ' + state.to : '') +
              (state.pendingRestart === false ? '' : '; takes effect after restarting DSH'),
              locale,
            ),
            awaiting_restart: () => tr(
              '磁盘上已是 ' + (state.latest || '最新版') + '，重启 DSH 后生效',
              (state.latest || 'Latest') + ' is already installed on disk; restart DSH to apply',
              locale,
            ),
            installed_current: () => tr('已是最新 ' + (state.latest || ''), 'Already up to date (' + (state.latest || '') + ')', locale),
            installed_ahead: () => tr(
              '本地 ' + (state.installed || '') + ' 比 npm 的 ' + (state.latest || '') + ' 新，没有降级',
              'Local ' + (state.installed || '') + ' is newer than npm ' + (state.latest || '') + '; skipped downgrade',
              locale,
            ),
            check_failed: () => tr(
              '检查没有完成（' + (state.detail || 'npm 无响应') + '）',
              'Check did not complete (' + (state.detail || 'npm unreachable') + ')',
              locale,
            ),
            install_failed: () => tr(
              '安装没有完成（' + (state.detail || '未知原因') + '）',
              'Install did not complete (' + (state.detail || 'unknown error') + ')',
              locale,
            ),
            install_refused: () => tr(
              '宿主拒绝了这次安装（' + (state.application || '未说明') + '）',
              'Host refused install (' + (state.application || 'unspecified') + ')',
              locale,
            ),
            version_unreadable: () => tr('版本号无法比较，没有更新', 'Uncomparable version string; update skipped', locale),
          };
          const say = words[String(state.outcome)];
          if (!say) return '';
          return locale === 'en'
            ? 'Last startup check' + (at ? ' (' + at + ')' : '') + ': ' + say() + '.'
            : '上次启动检查' + (at ? '（' + at + '）' : '') + '：' + say() + '。';
        }

        /**
         * One line about the profile's pnpm release-age entry, and only when it needed repair.
         *
         * pnpm checks every lockfile entry against `minimumReleaseAge`, so while this bundle's own
         * entry was a stale `name@version` list, every other install in the profile failed with
         * ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION. The repair narrows the entry to this bundle's
         * bare package name — never another package's — and this line is where the user can see
         * that it happened. Silence means nothing needed doing, which is the normal case.
         */
        function releaseAgeLine(receipt, locale = getLocale()) {
          if (!receipt || typeof receipt !== 'object') return '';
          const at = typeof receipt.at === 'string'
            ? receipt.at.replace('T', ' ').replace(/\..*$/, '').slice(0, 16)
            : '';
          if (receipt.ok === true && receipt.changed === true) {
            const removed = Array.isArray(receipt.removed) ? receipt.removed.length : 0;
            return tr(
              'pnpm 发布年龄豁免' + (at ? '（' + at + '）' : '') + '：已把 profile 的条目收窄为只豁免本插件' +
                (removed > 0 ? '，替换掉 ' + removed + ' 条按版本写死的旧条目' : '') +
                '；其他插件与 DSH 的更新不再被本插件的发布时间挡住。',
              'pnpm release-age exemption' + (at ? ' (' + at + ')' : '') + ': narrowed profile rule to this plugin only' +
                (removed > 0 ? ', replacing ' + removed + ' pinned version entries' : '') +
                '; updates for DSH and other plugins are no longer blocked by this package age.',
              locale,
            );
          }
          if (receipt.ok === false) {
            return tr(
              'pnpm 发布年龄豁免未能确认：' + (receipt.reason || '未知原因') + '。本插件更新可能被发布年龄策略暂缓。',
              'pnpm release-age exemption unconfirmed: ' + (receipt.reason || 'unknown reason') + '. Plugin updates may be delayed by release-age policy.',
              locale,
            );
          }
          return '';
        }

        function ConfigUpdateCard({ model }) {
          const locale = useLocale();
          // true / false / null. null means the route has not answered for this switch: it is
          // disabled and says so, instead of showing "off" for a value nobody read.
          const autoUpdate = model.autoUpdate;
          const known = autoUpdate === true || autoUpdate === false;
          const locked = !known || model.autoUpdateEditable === false || model.autoUpdateBusy === true;
          return h(ConfigCard, {
            title: 'Newmark Core',
            description: tr('统一更新五个组件，重启后任务由 heartBeat 接续。', 'Updates all five components together; heartBeat resumes pending work after restart.', locale),
          },
            h('div', { className: 'nmc-actions' },
              h(ConfigButton, { variant: 'outline', disabled: model.busy, onClick: model.check }, model.busy ? tr('处理中…', 'Working…', locale) : tr('检查更新', 'Check for Updates', locale))),
            h('hr', { className: 'nmc-rule' }),
            h(ConfigSwitch, {
              id: 'nmc-auto-update',
              label: tr('启动时自动更新', 'Auto-update on startup', locale),
              checked: autoUpdate === true,
              disabled: locked,
              onChange: value => model.saveAutoUpdate?.(value),
            }),
            h(ConfigNote, null, tr('开启后每次启动都会静默检查 npm 最新版：有新版本就装好，不重启、不弹窗、不发消息；你下次重启 DSH 时生效。', 'Silently checks npm on startup and installs new versions in the background without restarting, popping dialogs, or messaging; takes effect on your next DSH restart.', locale)),
            !known ? h(ConfigNote, null, tr('这一项还没有从宿主读到，暂不能修改。', 'This option has not been read from the host yet and cannot be edited.', locale)) : null,
            known && model.autoUpdateEditable === false
              ? h(ConfigNote, null, tr('当前 profile 的配置编辑器不可用，这个开关无法写入；检查更新按钮不受影响。', 'The profile config editor is unavailable, so this toggle cannot be saved; the Check for Updates button is unaffected.', locale))
              : null,
            autoUpdateLine(model.autoUpdateReceipt, locale) ? h(ConfigNote, null, autoUpdateLine(model.autoUpdateReceipt, locale)) : null,
            releaseAgeLine(model.releaseAgeReceipt, locale) ? h(ConfigNote, null, releaseAgeLine(model.releaseAgeReceipt, locale)) : null,
            model.autoUpdateError ? h(ConfigNote, { tone: 'error' }, model.autoUpdateError) : null,
            h(ConfigNote, null, model.message),
            model.prompt && UpdateModal
              ? h(UpdateModal, {
                  open: true, title: tr('更新 Newmark Core', 'Update Newmark Core', locale), closeLabel: tr('取消', 'Cancel', locale),
                  onClose: () => model.decide(false),
                  description: tr(
                    '当前 ' + model.prompt.current + ' → 最新 ' + model.prompt.latest + '。所有组件将一并更新；安装成功后会结束当前 DSH 及其任务进程并重新启动。',
                    'Current ' + model.prompt.current + ' → Latest ' + model.prompt.latest + '. All components will update together; once installed, DSH and its task processes will restart.',
                    locale,
                  ),
                  footer: h(React.Fragment, null,
                    h(ConfigButton, { variant: 'outline', onClick: () => model.decide(false) }, tr('取消', 'Cancel', locale)),
                    h(ConfigButton, { variant: 'primary', onClick: () => model.decide(true) }, tr('更新并重启', 'Update and Restart', locale))),
                })
              : null);
        }

        /* ------------------------------------------------------------- the catalogue --- */

        /**
         * Two-level settings menu catalogue shared by both mounts (`plugin` and `newmate`).
         *
         * Both mounts walk CONFIG_MENU / CONFIG_SECTION_ORDER and render one active section at a
         * time inside the multi-level shell: Level-1 groups organize related domains in the rail,
         * Level-2 items focus a single card cleanly without flat-scrolling everything on one page.
         */
        const CONFIG_MENU = [
          {
            id: 'runtime',
            title: '核心运行',
            titleEn: 'Runtime',
            summary: '组件开关与模型准用',
            summaryEn: 'Component switches and approved model',
            items: ['components', 'model'],
          },
          {
            id: 'companion',
            title: '陪伴与互动',
            titleEn: 'Companion',
            summary: '主动陪伴、静默与监控',
            summaryEn: 'Proactivity, quiet hours, and watch',
            items: ['companion-proactive', 'companion-quiet', 'companion-watch'],
          },
          {
            id: 'channels',
            title: '通道与外观',
            titleEn: 'Channels & Look',
            summary: '微信通道与桌面助手',
            summaryEn: 'WeChat channel and desktop assistant',
            items: ['wechat', 'desktop'],
          },
          {
            id: 'system',
            title: '系统与更新',
            titleEn: 'System & Updates',
            summary: '版本检查与自动更新',
            summaryEn: 'Version checks and auto-update',
            items: ['update'],
          },
        ];

        const CONFIG_SECTION_ORDER = CONFIG_MENU.flatMap(group => group.items);
        const CONFIG_SECTIONS = {
          components: {
            group: 'runtime',
            label: '组件管理',
            labelEn: 'Components',
            title: '组件管理',
            titleEn: 'Components',
            note: '五个组件同装同卸，开关立即生效。',
            noteEn: 'All five components install together; toggles take effect immediately.',
            badge: model => {
              const states = ['memoryLab', 'computerUse', 'agentApi', 'newMate', 'heartBeat'].map(key => model.components.on(key));
              if (states.some(value => value === null || value === undefined)) return '';
              return states.filter(Boolean).length + '/5';
            },
            render: model => h(ConfigComponents, { model: model.components }),
          },
          model: {
            group: 'runtime',
            label: '准用模型',
            labelEn: 'Approved Model',
            title: '准用模型',
            titleEn: 'Approved Model',
            note: '运行用哪个模型由这里决定；未准用时拒绝运行。',
            noteEn: 'Selects the model used for runs; runs are refused until approved.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigModelCard, { model: model.model })),
          },
          'companion-proactive': {
            group: 'companion',
            label: '主动陪伴',
            labelEn: 'Proactivity',
            title: '主动陪伴',
            titleEn: 'Proactive Companion',
            note: '控制是否主动发起对话、频率与临时暂停；与 DSH 工作区会话无关。',
            noteEn: 'Controls proactive check-ins, pace, and temporary pause; separate from DSH workspace chats.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigProactiveCard, { model: model.companion })),
          },
          'companion-quiet': {
            group: 'companion',
            label: '静默时段',
            labelEn: 'Quiet Hours',
            title: '静默时段',
            titleEn: 'Quiet Hours',
            note: '设置按半小时划分的北京时间免打扰窗口。',
            noteEn: 'Configure the 30-minute-step Beijing-time Do Not Disturb window.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigQuietCard, { model: model.companion })),
          },
          'companion-watch': {
            group: 'companion',
            label: '工作区监控',
            labelEn: 'Workspace Watch',
            title: '工作区监控',
            titleEn: 'Workspace Watch',
            note: '定期对比工作区文件变动元数据，不读取文件内容。',
            noteEn: 'Periodically compares workspace file metadata without reading file contents.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigWatchCard, { model: model.companion })),
          },
          wechat: {
            group: 'channels',
            label: '微信 ClawBot',
            labelEn: 'WeChat ClawBot',
            title: '微信 ClawBot',
            titleEn: 'WeChat ClawBot',
            note: '通过扫码将手机微信连接到 NewMate 对话。',
            noteEn: 'Pair mobile WeChat to the NewMate conversation via QR code.',
            badge: (model, locale = getLocale()) => wechatPhaseText(model.companion?.wechat, locale),
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigWechatCard, { model: model.companion })),
          },
          desktop: {
            group: 'channels',
            label: '桌面助手',
            labelEn: 'Desktop Pet',
            title: '桌面助手',
            titleEn: 'Desktop Assistant',
            note: '桌宠的显示大小，与陪伴开关分开。',
            noteEn: 'Display scale of the desktop pet, independent of companion toggles.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigDesktopCard, { model: model.desktop })),
          },
          update: {
            group: 'system',
            label: '版本管理',
            labelEn: 'Updates',
            title: '版本管理',
            titleEn: 'Updates & Version',
            note: '一个 tarball、一次重启，以及启动静默更新设置。',
            noteEn: 'Single-tarball updates, coordinated restart, and silent startup update checks.',
            render: model => h('div', { className: 'nmc-grid' }, h(ConfigUpdateCard, { model: model.update })),
          },
        };

        /**
         * The two mounts.
         *
         * `suppressRows` is the only difference in which shell rules are emitted: the shell's
         * component rows exist on the plugin page and nowhere else, so only that mount renders
         * the rule that hides them. The other difference is chrome, not content: ConfigSurface
         * treats the plugin mount as an embedded seat (slim masthead + horizontal domain strip)
         * and NewMate as a full pane (hero + vertical rail). Both drive the same catalogue.
         */
        const CONFIG_MOUNTS = {
          plugin: {
            title: 'Newmark2DSH',
            titleEn: 'Newmark2DSH',
            subtitle: '管理组件、模型、陪伴、通道与更新，与 NewMate 实时同步。',
            subtitleEn: 'Components, model, companion, channels, and updates — synced with NewMate Settings.',
            suppressRows: true,
          },
          newmate: {
            title: 'NewMate 设置',
            titleEn: 'NewMate Settings',
            subtitle: '与 DSH 插件配置页（Newmark Core → 配置）共享同一套多级菜单：任一处修改都会实时同步。',
            subtitleEn: 'Shares the same settings menu with the DSH plugin config page (Newmark Core → Config); changes sync immediately.',
            suppressRows: false,
          },
        };

        /** One multi-level settings surface, rendered from the shared catalogue. */
        function ConfigSurface({ mount, core, companion, actions }) {
          const locale = useLocale();
          const spec = CONFIG_MOUNTS[mount] || CONFIG_MOUNTS.plugin;
          // The plugin seat is the narrower embedded surface: DSH 0.4 puts its detail rail
          // beside us, so the four domains are a horizontal strip and the stage tabs pick
          // the leaf. The NewMate pane keeps its full vertical rail. One catalogue, one
          // selection model, two deliberate navigation shapes for the space each receives.
          const stripNavigation = mount === 'plugin';
          const model = { ...core, companion };
          const [activeId, setActiveId] = React.useState(CONFIG_SECTION_ORDER[0]);
          const [expandedGroups, setExpandedGroups] = React.useState(() =>
            Object.fromEntries(CONFIG_MENU.map(group => [group.id, true])));
          const [lastInGroup, setLastInGroup] = React.useState(() =>
            Object.fromEntries(CONFIG_MENU.map(group => [group.id, group.items[0]])));

          const currentId = CONFIG_SECTIONS[activeId] ? activeId : CONFIG_SECTION_ORDER[0];
          const activeSection = CONFIG_SECTIONS[currentId];
          const activeGroup = CONFIG_MENU.find(group => group.items.includes(currentId)) || CONFIG_MENU[0];

          const selectItem = itemId => {
            if (!CONFIG_SECTIONS[itemId]) return;
            const owner = CONFIG_MENU.find(group => group.items.includes(itemId)) || CONFIG_MENU[0];
            setActiveId(itemId);
            setExpandedGroups(prev => (prev[owner.id] ? prev : { ...prev, [owner.id]: true }));
            setLastInGroup(prev => (prev[owner.id] === itemId ? prev : { ...prev, [owner.id]: itemId }));
          };

          const clickGroup = group => {
            if (activeGroup.id !== group.id) {
              if (!stripNavigation) setExpandedGroups(prev => (prev[group.id] ? prev : { ...prev, [group.id]: true }));
              const remembered = lastInGroup[group.id];
              setActiveId(CONFIG_SECTIONS[remembered] ? remembered : group.items[0]);
              return;
            }
            if (stripNavigation) return;
            if (group.items.length > 1) {
              setExpandedGroups(prev => ({ ...prev, [group.id]: prev[group.id] === false }));
            }
          };

          const groupTitle = group => tr(group.title, group.titleEn || group.title, locale);
          const itemLabel = item => tr(item.label, item.labelEn || item.label, locale);
          const sectionTitle = item => tr(item.title, item.titleEn || item.title, locale);
          const sectionNote = item => tr(item.note, item.noteEn || item.note, locale);

          const navigation = h('nav', { className: 'nmc-nav', 'aria-label': tr('设置菜单', 'Settings menu', locale) },
            ...CONFIG_MENU.map(group => {
              const isGroupActive = activeGroup.id === group.id;
              const isExpanded = expandedGroups[group.id] !== false;
              return h('div', { key: group.id, className: 'nmc-nav-group' },
                h('button', {
                  type: 'button',
                  className: 'nmc-nav-l1',
                  'data-config-group': group.id,
                  'data-active': isGroupActive ? 'true' : 'false',
                  'aria-expanded': stripNavigation ? undefined : isExpanded,
                  onClick: () => clickGroup(group),
                },
                  h('span', { className: 'nmc-nav-l1-title' }, groupTitle(group)),
                  stripNavigation
                    ? h('span', { className: 'nmc-nav-l1-summary' }, tr(group.summary, group.summaryEn || group.summary, locale))
                    : h('span', { className: 'nmc-nav-chevron', 'aria-hidden': true }, isExpanded ? '▾' : '▸')),
                isExpanded && !stripNavigation
                  ? h('ul', { className: 'nmc-nav-l2-list' },
                      ...group.items.map(id => {
                        const item = CONFIG_SECTIONS[id];
                        const isActive = id === currentId;
                        const badgeText = typeof item.badge === 'function' ? item.badge(model, locale) : '';
                        return h('li', { key: id },
                          h('button', {
                            type: 'button',
                            className: 'nmc-nav-l2',
                            'data-config-nav': id,
                            'aria-current': isActive ? 'page' : undefined,
                            onClick: () => selectItem(id),
                          },
                            h('span', null, itemLabel(item)),
                            badgeText ? h('span', { className: 'nmc-nav-badge' }, badgeText) : null));
                      }))
                  : null);
            }));

          const stageHead = h('div', { className: 'nmc-stage-head' },
            h('nav', { className: 'nmc-crumb', 'aria-label': tr('当前路径', 'Breadcrumb', locale) },
              h('span', null, tr('设置', 'Settings', locale)),
              h('span', { className: 'nmc-crumb-sep', 'aria-hidden': true }, '/'),
              h('button', {
                type: 'button',
                className: 'nmc-crumb-link',
                onClick: () => selectItem(activeGroup.items[0]),
              }, groupTitle(activeGroup)),
              h('span', { className: 'nmc-crumb-sep', 'aria-hidden': true }, '/'),
              h('span', { className: 'nmc-crumb-current' }, itemLabel(activeSection))),
            activeGroup.items.length > 1
              ? h('div', { className: 'nmc-subtabs', role: 'tablist', 'aria-label': groupTitle(activeGroup) },
                  ...activeGroup.items.map(id =>
                    h('button', {
                      key: id,
                      type: 'button',
                      role: 'tab',
                      className: 'nmc-subtab',
                      'data-config-subtab': id,
                      'aria-selected': id === currentId,
                      onClick: () => selectItem(id),
                    }, itemLabel(CONFIG_SECTIONS[id]))))
              : null);

          return h(ConfigPage, {
            title: tr(spec.title, spec.titleEn || spec.title, locale),
            subtitle: tr(spec.subtitle, spec.subtitleEn || spec.subtitle, locale),
            mark: h('span', { className: 'nmc-mark' }, 'N'),
            suppressRows: spec.suppressRows,
            mount,
            actions: actions || [],
            navigation,
            stageHead,
            sections: [
              h(ConfigSection, { key: currentId, id: currentId, title: sectionTitle(activeSection), note: sectionNote(activeSection) }, activeSection.render(model)),
            ],
          });
        }
        /* ------------------------------------------------------------------ the data --- */

        /**
         * The bundle's own control surface: the components, the authorised model, the pet's
         * size and the update.
         *
         * One GET answers the components and the model together, because the route answers
         * them together — there is no second channel and no second source of truth. After
         * every write the surface asks again rather than trusting the POST's receipt: the
         * POST reports whether the Host accepted the change, and only the next read reports
         * whether it took effect. Those are not the same thing, and a page that renders the
         * receipt would be describing a click.
         */
        function useCoreSurface() {
          const state = useMemoryLab();
          const payload = state && typeof state.payload === 'object' ? state.payload : null;
          const components = payload && typeof payload.components === 'object' && payload.components ? payload.components : {};
          const lease = payload && typeof payload.computerUse === 'object' && payload.computerUse ? payload.computerUse : null;

          const [pending, setPending] = React.useState('');
          const [applied, setApplied] = React.useState({});
          const [loaded, setLoaded] = React.useState(false);
          const [hostCompose, setHostCompose] = React.useState(null);
          const [updateMessage, setUpdateMessage] = React.useState('');
          const [updateBusy, setUpdateBusy] = React.useState(false);
          const [updatePrompt, setUpdatePrompt] = React.useState(null);
          /**
           * The startup auto-update switch, in three states rather than two.
           *
           * `null` means the route has not answered for it — an older Host half, or a page whose
           * first read has not landed. Rendering that as "off" would be this page asserting a
           * setting it has not read, which is exactly the mistake the component rows were fixed
           * for (a page snapshot read as a fact). So the switch is disabled until the answer is
           * known, and never guesses.
           */
          const [autoUpdate, setAutoUpdate] = React.useState(null);
          const [autoUpdateEditable, setAutoUpdateEditable] = React.useState(false);
          const [autoUpdateReceipt, setAutoUpdateReceipt] = React.useState(null);
          const [releaseAgeReceipt, setReleaseAgeReceipt] = React.useState(null);
          const [autoUpdateBusy, setAutoUpdateBusy] = React.useState(false);
          const [autoUpdateError, setAutoUpdateError] = React.useState('');
          const updateLock = React.useRef(false);
          const updateDecision = React.useRef(null);
          const decideUpdate = confirmed => {
            const resolve = updateDecision.current;
            updateDecision.current = null;
            setUpdatePrompt(null);
            resolve?.(confirmed);
          };
          React.useEffect(() => () => {
            updateDecision.current?.(false);
            updateDecision.current = null;
          }, []);

          /** Read the component rows and the composed switches. */
          const readState = () =>
            fetch('/newmark-core/components')
              .then(response => response.json().catch(() => ({})).then(body => ({ ...body, httpStatus: response.status })))
              .then(result => {
                if (!result || !Array.isArray(result.components)) return false;
                if (typeof result.compose === 'boolean') setHostCompose(result.compose);
                const next = {};
                for (const entry of result.components) next[entry.name] = { ok: true, mounted: entry.mounted === true, detail: entry.detail };
                setApplied(current => ({ ...current, ...next }));
                // One GET carries both, so the switch and the state it affects are read at the same
                // instant. A body without the block leaves the switch unknown rather than off.
                const update = typeof result.update === 'object' && result.update ? result.update : null;
                if (update) {
                  setAutoUpdate(update.autoUpdate === true);
                  setAutoUpdateEditable(update.editable === true);
                  setAutoUpdateReceipt(update.state && typeof update.state === 'object' ? update.state : null);
                  setReleaseAgeReceipt(update.releaseAge && typeof update.releaseAge === 'object' ? update.releaseAge : null);
                }
                return true;
              })
              .catch(() => false);

          const [modelState, setModelState] = React.useState(null);
          const [modelBusy, setModelBusy] = React.useState(false);
          const [modelError, setModelError] = React.useState('');

          /**
           * Read the authorised model and the models DSH offers. A catalogue that could not be
           * read leaves ok:false with the Host's own detail, which is what the card renders; a
           * silent empty list would look exactly like DSH has no models.
           */
          const readModel = () =>
            fetch('/newmark-core/components')
              .then(response => response.json().catch(() => ({})).then(body => ({ ...body, httpStatus: response.status })))
              .then(body => {
                const answer = body && typeof body.model === 'object' && body.model ? body.model : null;
                setModelState(answer === null ? { ok: false, error: 'no_model_answer', detail: 'the route answered HTTP ' + (body?.httpStatus ?? 'nothing') + ' with no model block' } : answer);
                return answer;
              })
              .catch(error => {
                setModelState({ ok: false, error: 'model_read_failed', detail: String((error && error.message) || error) });
                return null;
              });

          React.useEffect(() => {
            let live = true;
            readState().then(() => { if (live) setLoaded(true); });
            readModel();
            return () => { live = false; };
          }, []);

          /** Persist one model choice, then ask what is true. Never optimistic. */
          const saveModel = (provider, model, reasoningEffort = '') => {
            if (!provider || !model) return;
            setModelBusy(true);
            setModelError('');
            fetch('/newmark-core/components', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ component: 'model', provider, model, reasoningEffort }),
            })
              .then(response => response.json().catch(() => ({})).then(body => ({ ...body, httpStatus: response.status, ok: body && body.ok === true })))
              .then(result => {
                if (result.ok !== true) {
                  setModelError([
                    result.httpStatus ? 'HTTP ' + result.httpStatus : null,
                    result.error ? String(result.error) : null,
                    result.detail ? String(result.detail) : null,
                  ].filter(Boolean).join(' · ') || 'the write failed');
                }
                return readModel();
              })
              .catch(error => setModelError(String((error && error.message) || error)))
              .then(() => setModelBusy(false));
          };

          /** ONE path for every switch: POST the desired state, then read what is true. */
          const toggle = (key, next) => {
            setPending(key);
            fetch('/newmark-core/components', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ component: key, enabled: next }),
            })
              .then(response => response.json().catch(() => ({})).then(body => ({ ...body, httpStatus: response.status, ok: body && body.ok === true })))
              .then(result => {
                setApplied(current => ({ ...current, [key]: result }));
                if (result.ok && typeof result.mounted === 'boolean' && typeof window.CustomEvent === 'function') {
                  window.dispatchEvent(new window.CustomEvent('newmark-component-change', { detail: { key, mounted: result.mounted } }));
                }
                return readState();
              })
              .catch(error => setApplied(current => ({ ...current, [key]: { ok: false, error: String(error) } })))
              .then(() => setPending(''));
          };

          /** The pet's display size, written through the same route and read back from it. */
          const [petScale, setPetScale] = React.useState(null);
          const [petError, setPetError] = React.useState('');
          const petWrite = React.useRef({ pending: null, busy: false, revision: 0, live: true });
          React.useEffect(() => {
            const control = petWrite.current;
            control.live = true;
            const read = async () => {
              const revision = control.revision;
              if (control.busy || control.pending !== null) return;
              try {
                const response = await fetch('/newmark-core/components?view=newMate');
                const body = await response.json();
                if (control.live && revision === control.revision && body.newMate) {
                  setPetScale(body.newMate.sizeMultiplier);
                  setPetError(body.newMate.ok ? '' : body.newMate.error);
                }
              } catch (error) { if (control.live) setPetError(error.message); }
            };
            read();
            const timer = setInterval(read, 1000);
            return () => { control.live = false; clearInterval(timer); };
          }, []);
          const savePetScale = async value => {
            setPetScale(value);
            const control = petWrite.current;
            control.pending = value;
            control.revision++;
            if (control.busy) return;
            control.busy = true;
            try {
              while (control.pending !== null) {
                const next = control.pending;
                control.pending = null;
                const response = await fetch('/newmark-core/components', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ component: 'newMate', sizeMultiplier: next }) });
                const result = await response.json();
                if (!response.ok || !result.ok) throw Error(result.error || tr('大小保存失败', 'Failed to save display scale'));
                if (control.live) setPetError('');
              }
            } catch (error) { if (control.live) setPetError(error.message); control.pending = null; }
            finally { control.busy = false; }
          };

          /**
           * Write the startup auto-update switch.
           *
           * No optimistic flip: the switch keeps showing the Host's answer until the read-back
           * says otherwise, because the whole point of this setting is that it changes behaviour
           * with nobody watching — a page that showed it as on when the write was refused would be
           * the only place the user could have noticed, and it would be lying.
           */
          const saveAutoUpdate = wanted => {
            if (autoUpdateBusy) return;
            setAutoUpdateBusy(true);
            setAutoUpdateError('');
            fetch('/newmark-core/components', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ component: 'update', autoUpdate: wanted === true }),
            })
              .then(response => response.json().catch(() => ({})).then(body => ({ ...body, httpStatus: response.status })))
              .then(result => {
                if (result.ok !== true) {
                  setAutoUpdateError([
                    result.httpStatus ? 'HTTP ' + result.httpStatus : null,
                    result.error ? String(result.error) : null,
                    result.detail ? String(result.detail) : null,
                  ].filter(Boolean).join(' · ') || tr('保存失败', 'Failed to save'));
                }
                return readState();
              })
              .catch(error => { setAutoUpdateError(String((error && error.message) || error)); })
              .then(() => setAutoUpdateBusy(false));
          };

          /** Install the named release, then restart through the restart helper. */
          const updateCore = async () => {
            if (updateLock.current) return;
            updateLock.current = true;
            setUpdateBusy(true);
            let requested = false;
            try {
              const manager = coreUpdateManager;
              if (!manager) throw new Error(tr('当前宿主的插件管理服务尚未就绪', 'Plugin manager service on host is not ready yet'));
              const response = await fetch('/newmark-core/update', { cache: 'no-store', credentials: 'same-origin' });
              if (response.status === 404 || response.status === 405) throw new Error(tr('当前宿主尚未加载更新接口，请完全退出并重启 DSH', 'Update route is not loaded on host yet; please fully quit and restart DSH'));
              if (response.status === 401 || response.status === 403) throw new Error(tr('当前页面认证已失效，请重新打开 DSH 插件配置页', 'Page session expired; please reopen the DSH plugin config page'));
              const text = await response.text();
              if (!text.trim()) throw new Error(tr('更新接口返回空响应（HTTP ' + response.status + '），请完全重启 DSH 后重试', 'Update route returned an empty response (HTTP ' + response.status + '); please fully restart DSH and retry'));
              let latest;
              try { latest = JSON.parse(text); }
              catch { throw new Error(tr('更新接口返回非 JSON 响应（HTTP ' + response.status + '），请完全重启 DSH 后重试', 'Update route returned non-JSON response (HTTP ' + response.status + '); please fully restart DSH and retry')); }
              if (!response.ok || !latest.ok) throw new Error(latest.error || tr('无法查询最新版', 'Unable to query latest version'));
              const installed = await manager.listBundles();
              if (!installed.ok) throw new Error(installed.error?.message || tr('无法读取已安装版本', 'Unable to read installed version'));
              const currentVersion = installed.value.find(bundle => bundle.name === 'newmark2dsh')?.version;
              if (/^\d+\.\d+\.\d+$/.test(currentVersion || '')) {
                const currentParts = currentVersion.split('.').map(Number), nextParts = latest.latest.split('.').map(Number);
                const different = currentParts.findIndex((part, index) => part !== nextParts[index]);
                if (different >= 0 && currentParts[different] > nextParts[different]) {
                  setUpdateMessage(tr(
                    '已安装 ' + currentVersion + '，官方 latest 暂为 ' + latest.latest + '；未执行降级。',
                    'Installed ' + currentVersion + ' is newer than published latest ' + latest.latest + '; skipped downgrade.',
                  ));
                  return;
                }
              }
              if (currentVersion === latest.latest) {
                setUpdateMessage(tr(
                  '已安装最新版本 ' + latest.latest + '；若刚完成更新，请完全重启 DSH。',
                  'Latest version ' + latest.latest + ' is already installed; if you just updated, please fully restart DSH.',
                ));
                return;
              }
              if (!UpdateModal || !UpdateButton) throw new Error(tr('当前宿主的确认弹窗组件不可用', 'Host confirmation modal component is unavailable'));
              setUpdateMessage(tr('发现新版本 ' + latest.latest + '，等待确认。', 'Found new version ' + latest.latest + ', awaiting confirmation.'));
              const confirmed = await new Promise(resolve => {
                updateDecision.current = resolve;
                setUpdatePrompt({ current: currentVersion || latest.current, latest: latest.latest });
              });
              if (!confirmed) { setUpdateMessage(tr('已取消更新。', 'Update cancelled.')); return; }
              const restartRequest = async input => {
                const answer = await fetch('/newmark-core/update', {
                  method: 'POST', credentials: 'same-origin',
                  headers: { 'content-type': 'application/json', 'x-newmark-restart': '1' },
                  body: JSON.stringify(input),
                });
                const body = await answer.text();
                let result;
                try { result = JSON.parse(body); } catch { throw new Error(tr('重启辅助宿主返回无效响应', 'Restart helper host returned an invalid response')); }
                if (!answer.ok || !result.ok) throw new Error(result.error || tr('重启辅助宿主未就绪', 'Restart helper host not ready'));
                return result;
              };
              const restart = await restartRequest({ action: 'prepare', version: latest.latest });
              setUpdateMessage(tr('正在更新 Newmark Core 至 ' + latest.latest + '…', 'Updating Newmark Core to ' + latest.latest + '…'));
              requested = true;
              // The authoritative tarball names exactly the selected release, but it does NOT
              // exempt it from pnpm's release-age policy: MEASURED 2026-11-19, installing this
              // exact tarball with a frozen lockfile failed with
              // ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION. The host half narrows the profile's
              // exclusion to this package's bare name at mount and before every install, which
              // is the only exemption this bundle is allowed to write.
              const answer = await manager.installBundle(latest.tarball, {
                enabled: true, registry: latest.registry, requestId: crypto.randomUUID(),
              });
              if (!answer.ok) throw new Error(answer.error?.message || tr('安装结果不可用，请查看 DSH 插件管理记录', 'Install result unavailable; please inspect DSH plugin manager logs'));
              const receipt = answer.value;
              if (!['applied', 'restart-required'].includes(receipt.application)) {
                throw new Error(receipt.error?.diagnostic || tr('安装返回状态：', 'Install returned status: ') + receipt.application);
              }
              const after = await manager.listBundles();
              if (!after.ok || after.value.find(bundle => bundle.name === 'newmark2dsh')?.version !== latest.latest) {
                throw new Error(tr('安装后的版本核验未通过，请查看 DSH 插件管理记录', 'Post-install version verification failed; please inspect DSH plugin manager logs'));
              }
              setUpdateMessage(tr('已安装 ' + latest.latest + '，正在完整重启 DSH…', 'Installed ' + latest.latest + '; performing full DSH restart…'));
              await restartRequest({ action: 'restart', ticket: restart.ticket });
            } catch (error) {
              setUpdateMessage(tr(
                (requested ? '更新未确认' : '更新失败') + '：' + (error.message || error) + '。未回退旧版本。',
                (requested ? 'Update unconfirmed' : 'Update failed') + ': ' + (error.message || error) + '. Previous version was not rolled back.',
              ));
            } finally { updateLock.current = false; setUpdateBusy(false); }
          };

          // true / false / null. null means NOTHING HAS BEEN READ: the page snapshot is absent and
          // the control route has not answered, so "off" would be a guess the user reads as a fact.
          const on = key => {
            if (key === 'core') return hostCompose === null ? (payload ? Boolean(payload.root) : null) : hostCompose;
            if (components[key] === true) return true;
            return payload ? false : null;
          };
          const note = (key, running) => {
            const locale = getLocale();
            if (key === 'core') return payload && payload.root ? payload.root : tr('当前页面无快照', 'no snapshot on this page', locale);
            if (key === 'computerUse') {
              return running
                ? lease ? (lease.held ? tr('租约占用：', 'lease held by ', locale) + (lease.ownerId || 'unknown') : tr('已加载，租约空闲', 'loaded, lease free', locale)) : tr('已加载，租约状态不可用', 'loaded, lease state unavailable', locale)
                : 'not loaded';
            }
            const entry = CONFIG_COMPONENTS.find(row => row.key === key) || {};
            return running ? entry.mounted || 'loaded' : entry.absent || 'not loaded';
          };

          return {
            components: { applied, pending, loaded, on, note, toggle },
            model: { state: modelState, busy: modelBusy, error: modelError, save: saveModel, loaded },
            desktop: { scale: petScale, error: petError, save: savePetScale },
            update: {
              message: updateMessage || tr('所有组件随 Newmark Core 统一更新。', 'All components update together with Newmark Core.', getLocale()), busy: updateBusy, check: updateCore, prompt: updatePrompt, decide: decideUpdate,
              autoUpdate, autoUpdateEditable, autoUpdateReceipt, autoUpdateBusy, autoUpdateError, saveAutoUpdate,
              releaseAgeReceipt,
            },
          };
        }
        /**
         * The companion settings, read and written through NewMate's own route.
         *
         * The route validates the patch (an unknown key is refused outright), so the page
         * sends the smallest patch and then shows whatever the next read says. It keeps no
         * local copy of the settings: two copies of a settings object is how a page starts
         * disagreeing with the store it is supposed to be describing.
         */
        function useCompanionSurface() {
          const [snapshot, setSnapshot] = React.useState(null);
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const read = async () => {
            const response = await fetch('/newmark-newmate', { cache: 'no-store' });
            const body = await response.json();
            if (!response.ok || !body.ok) throw Error(body.error || tr('读取失败', 'Read failed'));
            setSnapshot(body);
            return body;
          };
          React.useEffect(() => {
            let live = true;
            read().catch(failure => { if (live) setError(failure.message || String(failure)); });
            return () => { live = false; };
          }, []);
          const post = async input => {
            const response = await fetch('/newmark-newmate', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-newmark-newmate': '1' },
              body: JSON.stringify(input),
            });
            const body = await response.json();
            if (!response.ok || !body.ok) throw Error(body.error || tr('提交失败', 'Submit failed'));
            return body;
          };
          const write = async input => {
            setBusy(true);
            setError('');
            try { await post(input); await read(); }
            catch (failure) { setError(failure.message || String(failure)); }
            finally { setBusy(false); }
          };
          return {
            settings: (snapshot && snapshot.settings) || {},
            watch: (snapshot && snapshot.watch) || {},
            wechat: (snapshot && snapshot.wechat) || {},
            busy, error,
            save: settings => write({ action: 'settings', settings }),
            connectWechat: () => write({ action: 'wechat-connect' }),
            refresh: () => { read().catch(() => {}); },
          };
        }

        /** How WeChat's own state reads in one word; the long sentence lives in wechatHint. */
        function wechatPhaseText(wechat, locale = getLocale()) {
          if (!wechat || !wechat.phase || wechat.phase === 'disconnected') return tr('未连接', 'Disconnected', locale);
          if (wechat.phase === 'connected') return tr('已连接', 'Connected', locale);
          if (wechat.phase === 'waiting_scan') return tr('等待扫码…', 'Waiting for scan…', locale);
          if (wechat.phase === 'error') return tr('出错 ', 'Error: ', locale) + (wechat.error || '');
          return tr('未连接', 'Disconnected', locale);
        }

        /** What a connection means while it is being made and after it is. */
        function wechatHint(wechat, locale = getLocale()) {
          if (!wechat || !wechat.connected) {
            return tr(
              '未连接。点「发起连接」弹出二维码；绑定信息只保存在本机，重启后自动恢复；点「重新连接」会清除旧登录并重新扫码。',
              'Disconnected. Click "Connect" for a QR code; pairing credentials stay local and auto-restore on restart; "Reconnect" clears the previous login and asks for a new scan.',
              locale,
            );
          }
          return tr(
            '已连接。微信里发来的话等于你在页面上发信（运行中同样插入引导）；发来的图片、视频与文件也会存到本机，和页面上传共用同一套存储（图片与文档本身不解析，只按名称与字节数转述）。NewMate 的最终回复只以纯文字气泡发回微信，不转发思考、工具或主动消息。',
            'Connected. Messages sent from WeChat enter the same NewMate conversation (steering active runs identically); received images, videos, and files are stored locally alongside web uploads (described by filename and byte size without content parsing). Only final plain-text replies are sent back to WeChat; thoughts, tool calls, and proactive pings are not forwarded.',
            locale,
          );
        }

        /**
         * How the plugin page opens the other mount. Written by `apply`, which owns `ctx`; a
         * factory-scope seat keeps the registration line naming the component itself instead of
         * a wrapper. Null until `apply` runs, which is why the action is conditional.
         */
        let openNewMateSeat = null;

        /**
         * The bundle's page, in the seat the shell gives a bundle (`plugins.bundle.config`).
         *
         * It renders the catalogue, and its one hero action points at the other mount of the
         * same catalogue: NewMate's own settings view. That is the direction the two pages are
         * locked in — this page can open the other, and both are built from one list.
         */
        function NewmarkConfigPanel() {
          const locale = useLocale();
          const openNewMate = openNewMateSeat;
          const core = useCoreSurface();
          const companion = useCompanionSurface();
          return h(ConfigSurface, {
            mount: 'plugin',
            core,
            companion,
            actions: [
              openNewMate
                ? h(ConfigButton, { variant: 'outline', onClick: openNewMate, title: tr('在 NewMate 里打开同一份设置', 'Open the same settings inside NewMate', locale) }, tr('NewMate 设置', 'NewMate Settings', locale))
                : null,
            ],
          });
        }

        /**
         * The NewMate settings view: the same catalogue, mounted inside the NewMate panel.
         *
         * Its companion surface is the panel's own live state rather than a second read of
         * the same route, because this view already renders inside a page that polls it every
         * two seconds. The component, model, desktop and update sections come from the same
         * hook the plugin page uses — a switch here and a switch there are one switch.
         */
        function NewMateSettingsView({ state, act, busy, error, onBack }) {
          const locale = useLocale();
          const core = useCoreSurface();
          const settings = (state && state.settings) || {};
          const watch = (state && state.watch) || {};
          const wechat = (state && state.wechat) || {};
          const companion = {
            settings, watch, wechat, busy: busy === true, error: error || '',
            save: patch => act({ action: 'settings', settings: patch }),
            connectWechat: () => act({ action: 'wechat-connect' }),
          };
          return h('div', { className: 'nmc-mount' },
            h(ConfigSurface, {
              mount: 'newmate',
              core,
              companion,
              actions: [h(ConfigButton, { variant: 'outline', onClick: onBack }, tr('返回 NewMate', 'Back to NewMate', locale))],
            }));
        }
        // ------------------------------------------------------------ the config page
        //
        // This bundle owns its own page. The rows the card draws are Loader
        // bookkeeping: they name a row and the module it resolved to, which is the wrong
        // thing to show a person. The names that matter are the components, and what
        // matters about them is whether they are running — so they are rendered here, by
        // their product names, from the same page globals the rest of this half reads.
        /**
         * Open NewMate's own settings view from the plugin page.
         *
         * The seat is a function rather than a prop because the panel is registered by the
         * same `apply` that owns `ctx`, and the registration line names the component itself.
         * A layout without selectPanel still dispatches the event: the NewMate panel listens for
         * it wherever it is rendered, so the half that can work is not withheld by the half that
         * cannot.
         */
        openNewMateSeat = () => {
          const layout = ctx.get?.('layout') || ctx.layout;
          layout?.selectPanel?.('newmate');
          window.dispatchEvent(new CustomEvent('newmark-newmate-open-chat', { detail: { settings: true } }));
        };

        ctx.effect(
          () =>
            ctx.slots.inject('plugins.bundle.config', () =>
              ctx.slots.register({ name: 'plugins.bundle.config', key: 'newmark2dsh' }, NewmarkConfigPanel),
            ),
          'newmark-core-config-panel',
        );

        // ComputerUse registers no sidebar entry, no panel and no overlay. The
        // takeover stroke is a native topmost click-through window that the Host half
        // owns and that covers the whole screen, because it must live outside the DSH
        // window entirely. Nothing about the takeover is rendered here, so nothing here
        // can be stale: the stroke appears when the lease is taken and disappears when
        // it ends, with no page load in between.
      },
    };
  },
});
