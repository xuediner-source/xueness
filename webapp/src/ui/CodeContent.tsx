import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getLoadedHighlighter, loadHighlighter, type CodeLanguage } from './CodePreview';
import { CodeSettingsContext } from './codeDisplaySettings';
import './code-content.css';
// The settings and provider live in `codeDisplaySettings` so the workbench can mount the provider without this view.
export { CodeDisplayProvider, normalizeCodeSettings, type CodeDisplaySettings } from './codeDisplaySettings';
export function codeLanguage(path?: string): CodeLanguage | 'text' {
  const ext=path?.split('.').pop()?.toLowerCase();
  return ({ts:'typescript',tsx:'tsx',js:'javascript',mjs:'javascript',cjs:'javascript',jsx:'jsx',py:'python',json:'json',css:'css',html:'html',htm:'html',sh:'bash',zsh:'bash',bash:'bash',yml:'yaml',yaml:'yaml',md:'markdown',diff:'diff',patch:'diff',rs:'rust',go:'go',c:'cpp',h:'cpp',cpp:'cpp',hpp:'cpp',sql:'sql'} as Record<string,CodeLanguage>)[ext??'']??'text';
}
export type CodeHighlightTiming = 'immediate' | 'on-visible' | 'after-stream';
/** When highlight work may run: immediately, once the block has entered the
 * viewport, or never while its text is still streaming (the caller flips the
 * timing once the stream settles). */
export function shouldAttemptCodeHighlight(timing: CodeHighlightTiming, visibleOnce: boolean): boolean {
  return timing === 'immediate' || (timing === 'on-visible' && visibleOnce);
}
export const CodeContent = React.memo(function CodeContent({text,path,language,tone='neutral',highlightTiming='immediate',focusLines}:{text:string;path?:string;language?:CodeLanguage|'text';tone?:'neutral'|'add'|'remove';highlightTiming?:CodeHighlightTiming;/** First and last line to mark and bring into view. */focusLines?:readonly [number,number]}) {
  const {settings,dark}=useContext(CodeSettingsContext);
  const theme=dark?settings.darkTheme:settings.lightTheme;
  const lang=language??codeLanguage(path);
  const rootRef=useRef<HTMLDivElement|null>(null);
  // Without IntersectionObserver there is no viewport to wait for; treat the
  // block as visible so behavior falls back to highlighting immediately.
  const [visibleOnce,setVisibleOnce]=useState(typeof IntersectionObserver==='undefined');
  useEffect(()=>{
    if(visibleOnce||highlightTiming!=='on-visible') return;
    const node=rootRef.current;
    if(!node||typeof IntersectionObserver==='undefined'){setVisibleOnce(true);return;}
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){setVisibleOnce(true);observer.disconnect();}
    },{rootMargin:'160px 0px'});
    observer.observe(node);
    return()=>observer.disconnect();
  },[highlightTiming,visibleOnce]);
  // Highlight at most once per text/language/theme change, during render; the
  // effect only loads a missing theme or grammar and then re-renders.
  const eligible=lang!=='text'&&text.length<=200000&&shouldAttemptCodeHighlight(highlightTiming,visibleOnce);
  const h=eligible?getLoadedHighlighter(theme,lang):null;
  const [,setLoads]=useState(0);
  useEffect(()=>{
    if(!eligible||h) return;
    let live=true;
    loadHighlighter([theme],lang as CodeLanguage).then(()=>{if(live)setLoads(n=>n+1);},()=>{});
    return()=>{live=false;};
  },[eligible,h,theme,lang]);
  // While that load runs, keep the last highlight of the same text (e.g. across
  // a theme switch) rather than flashing plain text.
  const last=useRef(['','']);
  const html=useMemo(()=>{
    let value='';
    if(h){try{value=h.codeToHtml(text,{lang,theme});}catch{}}
    else if(eligible&&last.current[0]===text) value=last.current[1];
    last.current=[text,value];
    return value;
  },[h,text,lang,theme,eligible]);
  // The highlighter replaces the lines, so they are marked again after each change; the view moves only once per target.
  const [from,to]=focusLines??[0,0], shown=useRef('');
  useLayoutEffect(()=>{
    if(!from) return;
    const marked=[...rootRef.current?.querySelectorAll<HTMLElement>('.line')??[]].slice(from-1,to);
    for(const line of marked) line.dataset.focusLine='';
    const target=`${path}:${from}-${to}`;
    if(marked[0]&&shown.current!==target){shown.current=target;marked[0].scrollIntoView({block:'center'});}
    return()=>{for(const line of marked) delete line.dataset.focusLine;};
  },[from,to,path,html,text]);
  const props={className:`xn-code-content${settings.showLineNumbers?' has-line-numbers':''}${settings.wrapLongLines?' wraps-lines':''}`,style:{fontSize:`${settings.fontSizePx}px`},'data-testid':'primitive-code','data-tone':tone,'data-language':lang,'data-highlight-timing':highlightTiming};
  if (html) return <div ref={rootRef} {...props} dangerouslySetInnerHTML={{__html:html}}/>;
  const lines=text.split('\n');
  return <div ref={rootRef} {...props}><pre><code>{lines.map((line,i)=><React.Fragment key={i}><span className="line">{line||'\u200b'}</span>{i<lines.length-1?'\n':''}</React.Fragment>)}</code></pre></div>;
});
