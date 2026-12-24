import { tr, type ApiError } from "@reator-llm-local/shared";

export class SupervisorError extends Error {
  constructor(
    readonly code: ApiError["error"],
    message: string,
  ) {
    super(message);
  }
}

/** Another Action is already running on this Runtime. */
export const conflict = (m: string) => new SupervisorError("conflict", m);
export const notFound = (m: string) => new SupervisorError("not_found", m);
/** The Action makes no sense in the current state (e.g. load while stopped). */
export const notAllowed = (m: string) => new SupervisorError("not_allowed", m);
/** The Runtime refused or failed the Action. */
export const actionFailed = (m: string) => new SupervisorError("action_failed", m);
/** The user cancelled the Action; whatever it had started was undone. */
export const cancelled = (m: string) => new SupervisorError("cancelled", m);

/** Thrown by a Provider when its `start`/`load` was aborted and has been undone. */
export class ActionCancelledError extends Error {
  constructor() {
    super(tr("cancelado", "cancelled"));
  }
}
