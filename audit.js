// Keep the management history inside the encrypted record, never in logs or IPC.
const sources = new Set(["web", "mcp", "cli"]);
const kinds = new Set([
  "testStarted",
  "testPassed",
  "testFailed",
  "runnerIssued",
  "runnerUsed",
  "runnerRevoked",
  "fillApproved",
  "fillReleased",
  "fillCancelled",
  "browserLinked",
  "browserRevoked",
  "loginRequested",
  "loginSubmitted",
  "submissionFailed",
  "created",
  "restored",
  "updated",
  "approved",
  "expirySet",
  "expiryCleared",
  "sessionOnly",
  "sessionRequired",
  "sessionExpired",
  "revoked",
  "resumed",
  "reset",
  "loginStarted",
  "loginSuccess",
  "loginFailure",
  "reused",
  "readFailure",
]);
const stages = new Set([
  "connection",
  "forbidden",
  "missing",
  "rateLimit",
  "server",
  "unauthorized",
  "mail",
  "passwordForm",
  "deviceApproval",
  "form",
  "submit",
  "target",
  "marker",
  "content",
]);
const validTime = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value < 8640000000000000;

const actor = (id) =>
  typeof id === "string" && /^[a-f0-9]{32}$/.test(id) ? { serviceId: id } : {};
export function history(account) {
  const { events = [], success, failure } = account.audit ?? {};
  return {
    success: validTime(success) ? success : null,
    failure: validTime(failure) ? failure : null,
    events: events
      .slice(0, 50)
      .filter(
        (e) => validTime(e?.at) && sources.has(e.source) && kinds.has(e.kind),
      )
      .map(({ at, source, kind, stage, serviceId }) => ({
        at,
        source,
        kind,
        ...actor(serviceId),
        ...(stages.has(stage) ? { stage } : {}),
      })),
  };
}

export function recordEvent(account, source, kind, stage, serviceId) {
  if (!sources.has(source) || !kinds.has(kind)) throw Error("Invalid activity");
  const audit = history(account);
  const at = Date.now();
  if (kind === "loginSuccess") audit.success = at;
  if (kind === "loginFailure") audit.failure = at;
  audit.events.unshift({
    at,
    source,
    kind,
    ...actor(serviceId),
    ...(stages.has(stage) ? { stage } : {}),
  });
  audit.events.length = Math.min(50, audit.events.length);
  account.audit = audit;
}
