import React from "react";
import { File, FileCode2, FileImage, FileJson, FileText } from "lucide-react";
import "./file-chip.css";

const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|lua|sql|vue|svelte|css|scss|html?)$/i;
const DATA = /\.(?:json|ya?ml|toml|ini|xml|csv|lock)$/i;
const TEXT = /\.(?:md|mdx|txt|rst|log)$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico)$/i;

/**
 * One way to show a file everywhere (tool rows, approval card, change summary):
 * a type icon, the file name, its folder dimmed, and optional +/− line counts.
 * The caller splits the path (name and folder relative to the workspace).
 */
export function FileChip({ name, dir, title, added, removed, className = "" }: {
  name: string;
  dir?: string;
  title?: string;
  added?: number;
  removed?: number;
  className?: string;
}): React.JSX.Element {
  const Icon = CODE.test(name) ? FileCode2 : DATA.test(name) ? FileJson : TEXT.test(name) ? FileText : IMAGE.test(name) ? FileImage : File;
  // The full path is what the menu of the right mouse button works with.
  return <span className={`xn-file-chip ${className}`.trim()} title={title} {...title ? { "data-menu": "file", "data-menu-value": title } : {}}>
    <Icon size={13} className="xn-file-chip__icon" aria-hidden="true" />
    <span className="xn-file-chip__name">{name}</span>
    {dir ? <span className="xn-file-chip__dir">{dir}</span> : null}
    {added ? <span className="xn-file-chip__added">+{added}</span> : null}
    {removed ? <span className="xn-file-chip__removed">−{removed}</span> : null}
  </span>;
}
