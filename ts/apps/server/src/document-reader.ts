/** Word, Excel, PowerPoint and PDF files as text, while the Office plugin is on. */
import { documentText } from "@xueness/plugin-office";
import type { DocumentReader } from "@xueness/plugin-sessions";

export const documentReader = (enabled: (id: string) => boolean): DocumentReader | null => enabled("office") ? documentText : null;
