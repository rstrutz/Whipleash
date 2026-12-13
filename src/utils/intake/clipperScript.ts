import { CLIP_CLIPBOARD_PREFIX, MAX_CLIP_PAYLOAD_BYTES } from './clipSanitizer';

export const CLIP_MSG_READY = 'whipleash-clip-ready';
export const CLIP_MSG_PAYLOAD = 'whipleash-clip-payload';
export const CLIP_MSG_ACK = 'whipleash-clip-ack';

/**
 * Generates the self-contained Desktop Browser Clipper `javascript:` link bound to
 * the given Whipleash origin (`https://whipleash.app` or local preview origin).
 *
 * Dedicated extractors:
 * - Ultimate Guitar (`div.js-store` JSON store + `<pre>` fallback)
 * - Písničky-Akordy (`#songtext` / `.songtext` / `<pre>` + heading)
 * - Songsterr (heading/meta title, artist, tuning/instrument + URL + selection)
 * - YouTube (video title, channel, canonical URL + current playback timestamp)
 * - Generic fallback (selected text or page title + URL)
 *
 * Transfers JSON to `/clip` via `window.postMessage` handshake with a tagged
 * clipboard fallback (`WHIPLEASH_CLIP_V1:<json>`) if popups are blocked.
 */
export function buildBrowserClipperHref(appOrigin: string): string {
  const safeOrigin = appOrigin.replace(/\/+$/, '');
  const maxChars = Math.floor(MAX_CLIP_PAYLOAD_BYTES * 0.9);

  // Written as compact, self-contained ES2019-compatible IIFE (no external dependencies)
  const body = `
(function(){
  var ORIGIN=${JSON.stringify(safeOrigin)};
  var PREFIX=${JSON.stringify(CLIP_CLIPBOARD_PREFIX)};
  var READY=${JSON.stringify(CLIP_MSG_READY)};
  var SEND=${JSON.stringify(CLIP_MSG_PAYLOAD)};
  var ACK=${JSON.stringify(CLIP_MSG_ACK)};
  var MAX=${maxChars};
  var h=location.hostname.replace(/^www\\./,'').toLowerCase();
  var sel=(window.getSelection&&String(window.getSelection()||'').trim())||'';
  var p={title:'',artist:'',sourceUrl:location.href,sourceHost:h,content:'',metadata:{}};
  function txt(s){var e=document.querySelector(s);return e?(e.textContent||'').trim():'';}
  if(h.indexOf('ultimate-guitar.com')!==-1){
    try{
      var st=document.querySelector('.js-store');
      var raw=st&&st.getAttribute('data-content');
      if(raw){
        var d=JSON.parse(raw);
        var pg=d&&d.store&&d.store.page&&d.store.page.data;
        if(pg&&pg.tab){
          p.title=pg.tab.song_name||'';
          p.artist=pg.tab.artist_name||'';
        }
        if(pg&&pg.tab_view){
          if(pg.tab_view.wiki_tab&&pg.tab_view.wiki_tab.content){
            p.content=pg.tab_view.wiki_tab.content;
          }
          var m=pg.tab_view.meta||{};
          if(m.tuning&&m.tuning.name)p.metadata.tuning=m.tuning.name;
          if(m.capo)p.metadata.capo=Number(m.capo);
          if(m.tonality)p.metadata.key=m.tonality;
        }
      }
    }catch(_){}
    if(!p.content){
      var pre=document.querySelector('pre, code pre');
      p.content=(pre&&pre.innerText)||sel;
    }
    if(!p.title){
      p.title=(txt('h1')||document.title).replace(/\\s*(?:CHORDS|TAB|TABS|BASS|UKULELE).*$/i,'').trim();
    }
  }else if(h.indexOf('pisnicky-akordy.cz')!==-1){
    var box=document.querySelector('#songtext, .songtext, pre');
    p.content=(box&&box.innerText)||sel;
    p.title=txt('h1')||document.title.replace(/\\s*[-–|].*$/,'').trim();
    p.artist=txt('h2 a, .breadcrumb li:nth-child(2) a, .artist-name');
  }else if(h.indexOf('songsterr.com')!==-1){
    p.title=txt('h1 [aria-label="title"], h1 span, h1')||document.title.replace(/\\s*Tab.*$/i,'').trim();
    p.artist=txt('h1 a, [aria-label="artist"]');
    p.content=sel||('Songsterr tab: '+location.href);
  }else if(h==='youtube.com'||h==='m.youtube.com'||h==='youtu.be'||h==='music.youtube.com'){
    p.title=(txt('h1.ytd-watch-metadata yt-formatted-string, h1.ytd-video-primary-info-renderer')||document.title).replace(/\\s*[-–|]\\s*YouTube$/i,'').replace(/^\\(\\d+\\)\\s*/,'').trim();
    p.artist=txt('#owner #channel-name a, ytd-channel-name a');
    var v=document.querySelector('video');
    var u=new URL(location.href);
    if(v&&v.currentTime>=5){u.searchParams.set('t',String(Math.floor(v.currentTime)));}
    p.sourceUrl=u.toString();
    p.content=p.sourceUrl;
  }else{
    p.title=document.title||'';
    p.content=sel||location.href;
  }
  if(p.content&&p.content.length>MAX){p.content=p.content.slice(0,MAX);}
  var serialized=PREFIX+JSON.stringify(p);
  function copyFallback(){
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(serialized).then(function(){
        alert('Popup blocked. Chart copied to clipboard. Open Whipleash /clip and click Paste.');
      },function(){
        prompt('Copy this clipped song and paste it into Whipleash /clip:',serialized);
      });
    }else{
      prompt('Copy this clipped song and paste it into Whipleash /clip:',serialized);
    }
  }
  var w=window.open(ORIGIN+'/clip?from=clipper','whipleash_clipper');
  if(!w){copyFallback();return;}
  var done=false;
  function send(){try{w.postMessage({type:SEND,payload:p},ORIGIN);}catch(_){}}
  function onMsg(ev){
    if(ev.origin!==ORIGIN||!ev.data)return;
    if(ev.data.type===READY){send();}
    else if(ev.data.type===ACK){done=true;cleanup();}
  }
  function cleanup(){window.removeEventListener('message',onMsg);clearInterval(iv);clearTimeout(to);}
  window.addEventListener('message',onMsg);
  var iv=setInterval(function(){if(!done)send();},350);
  var to=setTimeout(function(){cleanup();},7000);
  send();
})();`.replace(/\s*\n\s*/g, '');

  return `javascript:${body}`;
}
