export function toErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "MavMeta could not reach the backend process.";
}
