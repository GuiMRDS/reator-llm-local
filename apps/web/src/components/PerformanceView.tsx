import { useState } from "react";
import { servingText } from "../logic/agents.ts";
import { tr, type LiveRequest, type Metrics, type Snapshot } from "@reator-llm-local/shared";
import { formatBytes } from "../logic/present.ts";
import { perfResources, type PerfResource } from "../logic/performance.ts";
import { PerfChart } from "./PerfChart.tsx";

export interface PerformanceViewProps {
  snapshot: Snapshot | null;
  metrics: Metrics[];
  /** Agents using local models through the Gateway now (ADR-0013). */
  live?: LiveRequest[];
}

/** Machine resources in coolant, the local AI (Runtimes) in yellow. */
const colorOf = (r: PerfResource) => (r.group === "agent" ? "var(--yellow)" : "var(--coolant)");

const R = 17;
const CIRC = 2 * Math.PI * R;

/** A tiny Reator core: the resource's current level as a ring. */
function Ring({ level }: { level: number | null }) {
  const f = level === null ? 0 : Math.max(0, Math.min(100, level)) / 100;
  return (
    <svg className="ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r={R} className="ring-track" />
      <circle
        cx="22"
        cy="22"
        r={R}
        className="ring-arc"
        strokeDasharray={CIRC}
        strokeDashoffset={CIRC * (1 - f)}
      />
      <circle cx="22" cy="22" r="4" className="ring-core" />
    </svg>
  );
}

/** The detail of one resource: name, live readout, 60 s graphs, stats. */
function Stage({ r }: { r: PerfResource }) {
  const color = colorOf(r);
  const barTotal = r.bar?.parts.reduce((s, p) => s + p.value, 0) ?? 0;
  return (
    <div className="stage" key={r.key} style={{ ["--c" as string]: color }}>
      <header className="stage-head">
        <div>
          <span className="label">{r.device}</span>
          <h2>{r.name}</h2>
          {r.specs.length > 0 && (
            <dl className="stage-specs">
              {r.specs.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="stage-readout">
          <b>{r.readout.value}</b>
          <span>{r.readout.caption}</span>
        </div>
      </header>

      <div className="stage-graphs">
        <PerfChart graph={r.graph} color={color} />
        {r.extra && <PerfChart graph={r.extra} color={color} compact />}
        {r.bar && (
          <div className="stage-bar">
            <div className="pc-cap">
              <span>{r.bar.label}</span>
            </div>
            <div className="stage-bar-track">
              {r.bar.parts.map((p) => (
                <span
                  key={p.label}
                  data-tone={p.tone}
                  style={{ flexGrow: p.value / barTotal }}
                  title={`${p.label}: ${formatBytes(p.value)}`}
                />
              ))}
            </div>
            <div className="stage-bar-legend">
              {r.bar.parts.map((p) => (
                <span key={p.label}>
                  <i data-tone={p.tone} />
                  {p.label} {formatBytes(p.value)}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="stage-stats">
        {r.stats.map((s) => (
          <div key={s.label}>
            <span className="label">{s.label}</span>
            <b>{s.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

/** One column: a row of rings to pick a resource, and its detail below. */
function Column({
  title,
  label,
  resources,
  selected,
  onSelect,
  note,
}: {
  note?: string | null;
  title: string;
  label: string;
  resources: PerfResource[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const cur = resources.find((r) => r.key === selected) ?? resources[0];
  return (
    <section className="perf-col" aria-label={title}>
      <header className="perf-col-head">
        <span className="label">{label}</span>
        <h3>{title}</h3>
        {note && (
          <p className="perf-serving">
            <i aria-hidden="true" />
            {note}
          </p>
        )}
      </header>
      {resources.length === 0 ? (
        <p className="empty">{tr("Nenhum servidor de IA instalado.", "No AI server installed.")}</p>
      ) : (
        <>
          <nav className="perf-rail" aria-label={tr(`Recursos: ${title}`, `Resources: ${title}`)}>
            {resources.map((r) => (
              <button
                key={r.key}
                className={`rail-item ${r.key === cur!.key ? "on" : ""}`}
                style={{ ["--c" as string]: colorOf(r) }}
                onClick={() => onSelect(r.key)}
                aria-pressed={r.key === cur!.key}
              >
                <Ring level={r.level} />
                <span className="rail-text">
                  <b>{r.name}</b>
                  <span>{r.summary}</span>
                </span>
              </button>
            ))}
          </nav>
          <Stage r={cur!} />
        </>
      )}
    </section>
  );
}

/**
 * "Desempenho": the computer on the left, the local AI on the right, side by side — so
 * "is the AI what's using my machine?" is answered at a glance. Each column keeps Task
 * Manager's structure (pick a resource → 60 s graph, stats) in the Reator DS.
 */
export function PerformanceView({ snapshot, metrics, live = [] }: PerformanceViewProps) {
  const [machineKey, setMachineKey] = useState("cpu");
  const [aiKey, setAiKey] = useState("agent:all");
  const resources = perfResources(metrics, snapshot?.runtimes ?? []);
  if (!resources.length) {
    return (
      <p className="empty">
        {tr("Coletando a primeira leitura do computador…", "Taking the computer's first reading…")}
      </p>
    );
  }
  return (
    <div className="perf2">
      <Column
        title={tr("Computador", "Computer")}
        label={tr("Hardware desta máquina", "This machine's hardware")}
        resources={resources.filter((r) => r.group === "machine")}
        selected={machineKey}
        onSelect={setMachineKey}
      />
      <Column
        title={tr("IA local", "Local AI")}
        label={tr("Servidores de IA rodando aqui", "AI servers running here")}
        resources={resources.filter((r) => r.group === "agent")}
        selected={aiKey}
        onSelect={setAiKey}
        note={servingText(live, snapshot)}
      />
    </div>
  );
}
