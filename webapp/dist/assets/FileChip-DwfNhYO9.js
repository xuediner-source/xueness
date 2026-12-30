import{j as s}from"./react-vendor-lCnFiIP3.js";import{F as p}from"./file-chip-BXt1duoF.js";import{c}from"./xuenessShortcutDisplay-6XT9fuLU.js";import{F as h}from"./file-BP3U_6Zf.js";/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const r=[["path",{d:"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",key:"1oefj6"}],["path",{d:"M14 2v5a1 1 0 0 0 1 1h5",key:"wfsgrz"}],["path",{d:"M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1",key:"1oajmo"}],["path",{d:"M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1",key:"mpwhp6"}]],m=c("file-braces",r);/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const d=[["path",{d:"M4 12.15V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-3.35",key:"1wthlu"}],["path",{d:"M14 2v5a1 1 0 0 0 1 1h5",key:"wfsgrz"}],["path",{d:"m5 16-3 3 3 3",key:"331omg"}],["path",{d:"m9 22 3-3-3-3",key:"lsp7cz"}]],f=c("file-code-corner",d);/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const x=[["path",{d:"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",key:"1oefj6"}],["path",{d:"M14 2v5a1 1 0 0 0 1 1h5",key:"wfsgrz"}],["circle",{cx:"10",cy:"12",r:"2",key:"737tya"}],["path",{d:"m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22",key:"wt3hpn"}]],v=c("file-image",x),y=/\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|lua|sql|vue|svelte|css|scss|html?)$/i,_=/\.(?:json|ya?ml|toml|ini|xml|csv|lock)$/i,j=/\.(?:md|mdx|txt|rst|log)$/i,k=/\.(?:png|jpe?g|gif|webp|svg|bmp|ico)$/i;function N({name:e,dir:t,title:a,added:i,removed:l,className:n=""}){const o=y.test(e)?f:_.test(e)?m:j.test(e)?p:k.test(e)?v:h;return s.jsxs("span",{className:`xn-file-chip ${n}`.trim(),title:a,...a?{"data-menu":"file","data-menu-value":a}:{},children:[s.jsx(o,{size:13,className:"xn-file-chip__icon","aria-hidden":"true"}),s.jsx("span",{className:"xn-file-chip__name",children:e}),t?s.jsx("span",{className:"xn-file-chip__dir",children:t}):null,i?s.jsxs("span",{className:"xn-file-chip__added",children:["+",i]}):null,l?s.jsxs("span",{className:"xn-file-chip__removed",children:["−",l]}):null]})}export{N as F};
