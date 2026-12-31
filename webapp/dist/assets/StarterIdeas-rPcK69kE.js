import{j as t}from"./react-vendor-lCnFiIP3.js";import{t as r}from"./i18n-DtZWG7Fl.js";import{bp as m}from"./App-d5IrHB-g.js";import{c as e}from"./xuenessShortcutDisplay-6XT9fuLU.js";import{W as c}from"./wand-sparkles-BfLPAHND.js";import"./_commonjsHelpers-Cpj98o6Y.js";import"./reasoningLevels-DjtCwjps.js";import"./xuenessBridge-CrUuPAJC.js";import"./ListVirtualWindow-DGCx0P93.js";import"./optionalFrontend-Cho_HuUn.js";import"./composerAttachmentCleanup-BRE9kFzk.js";import"./undo-2-CNgWb4fq.js";import"./SessionPolling-jyrqcxYs.js";import"./file-chip-BXt1duoF.js";import"./link-2-D_k9F0Li.js";/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const l=[["path",{d:"M7 7h10v10",key:"1tivn9"}],["path",{d:"M7 17 17 7",key:"1vkiza"}]],h=e("arrow-up-right",l);/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const x=[["path",{d:"M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18",key:"gugj83"}]],u=e("table-2",x),j=[{id:"understand",Icon:m,title:"看懂一份资料",detail:"抓重点，解释术语，给出下一步",prompt:"请帮我读懂接下来附上的资料。我是新手，请先用三句话说明重点，再解释必要的术语，最后告诉我可以怎么做。"},{id:"organize",Icon:u,title:"整理一张表格",detail:"清理数据，算出结果，保存新文件",prompt:"请帮我整理接下来附上的表格：找出重复或缺失的数据，汇总关键数字，把结果保存为一个新文件，并告诉我改了什么。"},{id:"create",Icon:c,title:"做出一个小工具",detail:"从想法开始，一起做出可用的成果",prompt:"我想做一个帮我解决日常问题的小工具。我没有编程经验，请先问我最想解决什么问题，再帮我一步步做出可用的版本。"}];function V({onSelect:i,disabled:o=!1}){return t.jsx("div",{className:"xn-starter-ideas",role:"group","aria-label":r("从一个想法开始"),"data-testid":"starter-ideas",children:j.map(({id:a,Icon:s,title:n,detail:p,prompt:d})=>t.jsxs("button",{type:"button","data-testid":`starter-idea-${a}`,disabled:o,onClick:()=>i(r(d)),children:[t.jsxs("span",{className:"xn-starter-ideas__top",children:[t.jsx(s,{size:17,"aria-hidden":"true"}),t.jsx(h,{size:14,"aria-hidden":"true"})]}),t.jsx("strong",{children:r(n)}),t.jsx("span",{className:"xn-starter-ideas__detail",children:r(p)})]},a))})}export{V as StarterIdeas};
