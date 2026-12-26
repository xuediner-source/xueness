import { useEffect, useState } from 'react';
import { t as tr } from '../i18n';

const LONG_MS = 5000;
/** The place of a view that is still on its way. After a while it says that this takes longer than usual. */
export function ViewLoading({ label }: { label?: string }) {
  const [long, setLong] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLong(true), LONG_MS); return () => clearTimeout(timer); }, []);
  return <p role="status" className="xn-view-loading">{label ?? tr('正在加载界面…')}{long && <small>{tr('比平常久，后台可能正忙。好了会自己打开。')}</small>}</p>;
}
