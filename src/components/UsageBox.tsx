/**
 * The account's allowances, under the list: how much of the five hours and of
 * the week is used, as the agents running here last said. Nothing is shown
 * until one of them has said so.
 */
import { useEffect, useState } from "react";
import type { UsageLimit } from "../lib/api";
import { ago, level, resetsIn, standing } from "../lib/usage";
import { useSessions } from "../state/sessions";

function Row({ label, limit, now }: { label: string; limit: UsageLimit; now: number }) {
  const percent = Math.round(limit.percent);
  const reset = resetsIn(limit.resetsAt, now);
  return (
    <div className={`usage-row is-${level(limit.percent)}`} title={reset ? `${label}額度已用 ${percent}%，${reset}` : `${label}額度已用 ${percent}%`}>
      <span className="usage-label">{label}</span>
      <span className="usage-bar" role="progressbar" aria-label={`${label}額度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${Math.max(2, Math.min(100, limit.percent))}%` }} />
      </span>
      <span className="usage-percent">{percent}%</span>
    </div>
  );
}

export function UsageBox() {
  const limits = useSessions((s) => s.limits);
  const [now, setNow] = useState(() => Date.now());
  // The times count down, and an allowance that has started afresh is no longer what was heard.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => setNow(Date.now()), [limits]);

  const fiveHour = standing(limits.fiveHour, now);
  const sevenDay = standing(limits.sevenDay, now);
  if (!fiveHour && !sevenDay) return null;
  return (
    <div className="usage-box" aria-label="方案額度">
      {fiveHour && <Row label="5 小時" limit={fiveHour} now={now} />}
      {sevenDay && <Row label="本週" limit={sevenDay} now={now} />}
      <span className="usage-note" title="額度由執行中的 Claude Code 回報；沒有區塊在執行時不會更新">
        {[fiveHour ? resetsIn(fiveHour.resetsAt, now) : "", ago(limits.at, now)].filter(Boolean).join("・")}
      </span>
    </div>
  );
}
