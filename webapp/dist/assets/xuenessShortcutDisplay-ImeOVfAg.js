import{r as i}from"./react-vendor-Cf5_sXED.js";/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const m=(...t)=>t.filter((e,r,o)=>!!e&&e.trim()!==""&&o.indexOf(e)===r).join(" ").trim();/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const S=t=>t.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const M=t=>t.replace(/^([A-Z])|[\s-_]+(\w)/g,(e,r,o)=>o?o.toUpperCase():r.toLowerCase());/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const d=t=>{const e=M(t);return e.charAt(0).toUpperCase()+e.slice(1)};/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */var u={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round"};/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const W=t=>{for(const e in t)if(e.startsWith("aria-")||e==="role"||e==="title")return!0;return!1},b=i.createContext({}),L=()=>i.useContext(b),B=i.forwardRef(({color:t,size:e,strokeWidth:r,absoluteStrokeWidth:o,className:n="",children:s,iconNode:C,...l},y)=>{const{size:c=24,strokeWidth:f=2,absoluteStrokeWidth:g=!1,color:h="currentColor",className:w=""}=L()??{},k=o??g?Number(r??f)*24/Number(e??c):r??f;return i.createElement("svg",{ref:y,...u,width:e??c??u.width,height:e??c??u.height,stroke:t??h,strokeWidth:k,className:m("lucide",w,n),...!s&&!W(l)&&{"aria-hidden":"true"},...l},[...C.map(([A,x])=>i.createElement(A,x)),...Array.isArray(s)?s:[s]])});/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const q=(t,e)=>{const r=i.forwardRef(({className:o,...n},s)=>i.createElement(B,{ref:s,iconNode:e,className:m(`lucide-${S(d(t))}`,`lucide-${t}`,o),...n}));return r.displayName=d(t),r};function a(t){const r=(t??(typeof navigator>"u"?"":navigator.platform)).trim().toLowerCase();return r==="darwin"||r.startsWith("mac")}function K(t){const e=t??(typeof navigator>"u"?"":navigator.platform);return a(e)?"macos":e.trim().toLowerCase().startsWith("win")?"windows":"other"}function j(t){return typeof document>"u"||typeof document.querySelector!="function"||!document.querySelector(t)?!1:typeof document.querySelectorAll!="function"?!0:Array.from(document.querySelectorAll(t)).some(e=>typeof e.checkVisibility!="function"||e.checkVisibility())}function p(t,e){const r=a(e);return t.includes("|")?t.split("|").flatMap((o,n)=>[...n?[" / "]:[],...p(o.trim(),e)]):t.split("+").map(o=>o==="Mod"?r?"⌘":"Ctrl":o==="Ctrl"?"Ctrl":o==="Meta"?r?"⌘":"Win":o==="Alt"?r?"⌥":"Alt":o==="Shift"?r?"⇧":"Shift":o.startsWith("Arrow")?o.replace("Arrow",""):o)}function E(t,e){const r=a(e);return t.includes("|")?t.split("|").map(o=>E(o.trim(),e)).join(" / "):p(t,e).join(r?"":"+")}function v(t,e){return a(e)?!!(t.metaKey&&!t.ctrlKey):!!(t.ctrlKey&&!t.metaKey)}function z(t){typeof queueMicrotask=="function"?queueMicrotask(t):setTimeout(t,0)}function $(t){var o,n;if(!t)return!1;const e=t.target,r=!!(e&&typeof e.closest=="function"&&e.closest("[data-composing='true']"));return!!(t.compositionActive||r||t.isComposing||(o=t.nativeEvent)!=null&&o.isComposing||t.keyCode===229||((n=t.nativeEvent)==null?void 0:n.keyCode)===229||t.key==="Process"||t.key==="Dead")}export{p as a,E as b,q as c,z as d,v as e,a as f,$ as i,j as p,K as r};
