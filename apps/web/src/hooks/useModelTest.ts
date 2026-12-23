import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { DaemonError, type DaemonClient } from "../api/daemon-client.ts";
import {
  applyTestEvent,
  idleTest,
  localResult,
  runningTest,
  testTargetKey,
  type TestState,
  type TestTarget,
} from "../logic/model-test.ts";
import { tr } from "@reator-llm-local/shared";

/** The open Teste de modelo card: one at a time, in Controle or in Servidores. */
export interface ModelTest {
  target: TestTarget | null;
  state: TestState;
  /** Opens the card for this model (closing any other); same target toggles it closed. */
  toggle: (target: TestTarget) => void;
  close: () => void;
  /** Sends the question (or the fixed sentence for an embedding model). */
  run: (prompt: string) => void;
  /** Stops the test: closes the request and asks the Daemon to cancel. */
  cancel: () => void;
}

export function useModelTest(client: RefObject<DaemonClient>): ModelTest {
  const [target, setTargetState] = useState<TestTarget | null>(null);
  const [state, setState] = useState<TestState>(idleTest);
  const abortRef = useRef<AbortController | null>(null);
  // Callbacks read the target through a ref, so they stay stable for the components.
  const targetRef = useRef<TestTarget | null>(null);
  const setTarget = useCallback((t: TestTarget | null) => {
    targetRef.current = t;
    setTargetState(t);
  }, []);

  const stop = useCallback(() => {
    const ac = abortRef.current;
    abortRef.current = null;
    if (!ac) return;
    ac.abort();
    const t = targetRef.current;
    // The closed request already cancels it; the Ação covers a request that is slow to close.
    if (t?.kind === "runtime") {
      void client.current.perform({ kind: "cancel", runtimeId: t.runtimeId }).catch(() => {});
    }
  }, [client]);

  // A card that goes away (tab switch, unmount) never leaves a test running.
  useEffect(() => () => abortRef.current?.abort(), []);

  const close = useCallback(() => {
    stop();
    setTarget(null);
    setState(idleTest);
  }, [stop, setTarget]);

  const toggle = useCallback(
    (next: TestTarget) => {
      const same = targetRef.current && testTargetKey(targetRef.current) === testTargetKey(next);
      stop();
      setState(idleTest);
      setTarget(same ? null : next);
    },
    [stop, setTarget],
  );

  const run = useCallback(
    (prompt: string) => {
      const t = targetRef.current;
      if (!t || abortRef.current) return;
      const ac = new AbortController();
      abortRef.current = ac;
      setState(runningTest);
      const embedding = t.kind === "runtime" && t.embedding;
      const stream =
        t.kind === "runtime"
          ? client.current.testModel(t.runtimeId, t.modelId, prompt, ac.signal)
          : client.current.testServer(t.url, t.modelId, prompt, ac.signal);
      void (async () => {
        let ended = false;
        try {
          for await (const e of stream) {
            if (ac.signal.aborted) break;
            if (e.type === "result") ended = true;
            setState((s) => applyTestEvent(s, e));
          }
          if (!ended && !ac.signal.aborted) {
            const r = localResult(
              "failed",
              tr(
                "A conexão terminou antes do resultado.",
                "The connection ended before the result.",
              ),
              embedding,
            );
            setState((s) => ({ ...s, phase: "done", result: r }));
          }
        } catch (err) {
          if (!ac.signal.aborted) {
            const reason =
              err instanceof DaemonError
                ? err.message
                : tr("A conexão com o daemon caiu.", "The connection to the daemon dropped.");
            const r = localResult("failed", reason, embedding);
            setState((s) => ({ ...s, phase: "done", result: r }));
          }
        } finally {
          if (abortRef.current === ac) abortRef.current = null;
          if (ac.signal.aborted && !ended) {
            const r = localResult(
              "cancelled",
              tr("Teste cancelado.", "Test cancelled."),
              embedding,
            );
            setState((s) => (s.phase === "running" ? { ...s, phase: "done", result: r } : s));
          }
        }
      })();
    },
    [client],
  );

  return { target, state, toggle, close, run, cancel: stop };
}
