import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2027-01-01",
  items: [
    { title: "看得到模型的鼠标", detail: "模型操作内置浏览器时，网页上会有一个虚拟鼠标，让你看到它移到哪里、点了什么。它不会挡住你的操作。", view: "browser" },
    { title: "内置浏览器换了样子", detail: "上面只留标签页和地址两行，网页更大。地址栏末尾写着模型正在做什么；等你批准时，那里会变成按钮，一按就回到对话。" },
    { title: "不抢你正在看的网页", detail: "每个对话用自己的标签页，模型打开新网址不会换掉你正在看的那一页。" },
    { title: "网页操作更准", detail: "弹出的菜单和窗口会先让模型看到；网页还没准备好时，它会先等一下再点。" },
    { title: "认得出画面里的字", detail: "有些 Windows 程序不告诉系统自己有哪些按钮，控制电脑时会改为认画面上的字，全部在本机完成。字有时会认错。" },
    { title: "打字前看清楚密码框", detail: "Windows 没说清楚光标是不是在密码框里时，模型不会打字。" },
  ],
};
