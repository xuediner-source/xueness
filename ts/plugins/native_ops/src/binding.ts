import { NATIVE_OPS_DEFAULT_SELECTED, NATIVE_OPS_TOOL_NAMES, type NativeOpsBinding } from "./types.ts";

const DEFAULT_OWNER = "__default__";
const MAX_SELECTED_OWNERS = 256;
const ownerKey = (owner?: string): string => owner && owner.length <= 256 ? owner : "session";

function evictIfNeeded(selected: Map<string, Set<string>>): void {
  while (selected.size >= MAX_SELECTED_OWNERS) {
    let evicted = false;
    for (const key of selected.keys()) {
      if (key === DEFAULT_OWNER) continue;
      selected.delete(key);
      evicted = true;
      break;
    }
    if (!evicted) break;
  }
}

export function createNativeOpsBinding(): NativeOpsBinding {
  const selected = new Map<string, Set<string>>([[DEFAULT_OWNER, new Set(NATIVE_OPS_DEFAULT_SELECTED)]]);
  const binding: NativeOpsBinding = {
    selected,
    selectedFor(owner) {
      const key = owner ? ownerKey(owner) : DEFAULT_OWNER;
      let names = selected.get(key);
      if (names) {
        if (key !== DEFAULT_OWNER) {
          selected.delete(key);
          selected.set(key, names);
        }
        return names;
      }
      evictIfNeeded(selected);
      names = new Set(selected.get(DEFAULT_OWNER) ?? NATIVE_OPS_DEFAULT_SELECTED);
      selected.set(key, names);
      return names;
    },
    select(owner, names) {
      const current = binding.selectedFor(owner);
      for (const name of names) current.add(name);
      return [...current].filter((name) => NATIVE_OPS_TOOL_NAMES.includes(name));
    },
  };
  return binding;
}
