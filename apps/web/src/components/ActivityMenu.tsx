import { useEffect, useRef, useState } from "react";
import { tr, type ActivityEvent } from "@reator-llm-local/shared";
import { activityColor as COLOR, eventDetails, isChange } from "../logic/history.ts";
import { clockText, dayText } from "../logic/dates.ts";

const SEEN_KEY = "reator-llm-local.activity.seen";

/** Today: hh:mm(:ss). Other days get the date too (the history survives restarts). */
function when(iso: string, seconds: boolean): string {
  const d = new Date(iso);
  const t = clockText(d, seconds);
  return d.toDateString() === new Date().toDateString() ? t : `${dayText(d)} ${t}`;
}

/**
 * Top-bar activity: the latest event in one still line, plus a button that opens the
 * session history. New events since the last look show as a count.
 */
export function ActivityMenu({
  events: all,
  onOpenHistory,
}: {
  events: ActivityEvent[];
  onOpenHistory: () => void;
}) {
  // Agents' MCP queries stay in the Histórico tab: they neither show here nor count as new.
  const events = all.filter(isChange);
  const [open, setOpen] = useState(false);
  // "Seen up to" survives reloads too, so the count only shows what's really new.
  const [seenId, setSeen] = useState(
    () =>
      Number(localStorage.getItem(SEEN_KEY) ?? localStorage.getItem("llm-local.activity.seen")) ||
      0,
  );
  const setSeenId = (id: number) => {
    setSeen(id);
    try {
      localStorage.setItem(SEEN_KEY, String(id));
    } catch {
      /* storage unavailable: the count just resets on reload */
    }
  };
  const root = useRef<HTMLDivElement>(null);
  const last = events[0];
  // A "seen" marker beyond the newest id means the history was reset (file deleted):
  // count from zero again instead of hiding new events forever.
  const seen = last && seenId > last.id ? 0 : seenId;
  const unread = events.filter((e) => e.id > seen).length;

  // Opening or closing the list counts as having seen everything in it.
  const lastId = last?.id ?? 0;
  const close = () => {
    setOpen(false);
    setSeenId(lastId);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) {
        setOpen(false);
        setSeenId(lastId);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setSeenId(lastId);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, lastId]);

  return (
    <div className="activity" ref={root}>
      <button
        className={`activity-btn ${open ? "on" : ""}`}
        onClick={() => {
          if (open) close();
          else {
            setOpen(true);
            setSeenId(lastId);
          }
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={tr("Atividade desta sessão", "This session's activity")}
      >
        {last ? (
          <span className="activity-last" key={last.id}>
            <i style={{ ["--c" as string]: COLOR[last.kind] }} />
            <time>{when(last.at, false)}</time>
            <span>{last.text}</span>
          </span>
        ) : (
          <span className="activity-last idle">{tr("sem atividade ainda", "no activity yet")}</span>
        )}
        <span className="activity-label">
          {tr("Atividade", "Activity")}
          {unread > 0 && !open && (
            <b aria-label={tr(`${unread} novas`, `${unread} new`)}>{unread}</b>
          )}
        </span>
      </button>

      {open && (
        <div
          className="activity-pop"
          role="dialog"
          aria-label={tr("Atividade desta sessão", "This session's activity")}
        >
          <div className="activity-head">
            <b>{tr("Atividade", "Activity")}</b>
            <span>
              {tr("últimos", "last")} {events.length}{" "}
              {tr("eventos · salvos pelo daemon", "events · saved by the daemon")}
            </span>
          </div>
          {events.length === 0 ? (
            <p className="activity-empty">
              {tr(
                "Nada mudou ainda. Ligar, desligar, carregar e descarregar aparecem aqui, inclusive quando o runtime faz isso sozinho.",
                "Nothing has changed yet. Starting, stopping, loading and unloading show up here, also when the runtime does it by itself.",
              )}
            </p>
          ) : (
            <ol className="activity-list">
              {events.map((e) => (
                <li key={e.id}>
                  <i style={{ ["--c" as string]: COLOR[e.kind] }} />
                  <time dateTime={e.at}>{when(e.at, true)}</time>
                  <span>
                    {e.text}
                    {eventDetails(e).length > 0 && <small>{eventDetails(e).join(" · ")}</small>}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <button
            className="activity-more"
            onClick={() => {
              close();
              onOpenHistory();
            }}
          >
            {tr("Ver histórico completo →", "See the full history →")}
          </button>
        </div>
      )}
    </div>
  );
}
