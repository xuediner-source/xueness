/** English for going back to a message; loaded with the conversation, so that the start page stays small. */
const english: Record<string, string> = {
  "回到这里": "Go back to here",
  "回到这里：撤销之后的修改或对话": "Go back to here: undo later changes or messages",
  "回到这条消息": "Go back to this message",
  "正在查看之后改过的文件…": "Looking up files changed since…",
  "读不到文件的修改记录，只能回退对话：{0}": "The record of file changes can't be read, so only the conversation can go back: {0}",
  "这条消息之后没有改过文件。": "No files were changed after this message.",
  "{0} 之后又被改过，为了不盖掉那些改动，文件不能一起还原。": "{0} changed again later. To keep those changes, the files can't be restored.",
  "会还原 {0} 个文件：": "{0} files will be restored:",
  "只包括它用文件工具改的；用命令改的文件不在记录里。": "Only changes made with the file tools are included. Files changed by commands are not on record.",
  "回退对话会去掉这条消息和之后的全部内容，原话放回输入框。": "Rewinding the conversation removes this message and everything after it. Its text goes back into the message box.",
  "只还原文件": "Restore files only",
  "只回退对话": "Rewind conversation only",
  "都回退": "Do both",
  "文件已还原，但对话没能回退：{0}": "The files were restored, but the conversation could not be rewound: {0}",
};
export default english;
