/** Error with a stable machine-readable code, surfaced to MCP clients and REST callers. */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "AppError";
  }
}

export const Errors = {
  notFound: (what = "profile") => new AppError(`${what}_not_found`, `${what} not found`, 404),
  humanInControl: () =>
    new AppError(
      "human_in_control",
      "A human has taken over this browser. Wait until they hand control back, then retry.",
      423,
    ),
  notOpen: () => new AppError("profile_not_open", "The profile is not running. Call open_profile first.", 409),
  tooManyActive: (max: number) =>
    new AppError("too_many_active_profiles", `At most ${max} profiles can run at the same time. Close one first.`, 429),
  tooManyProfiles: (max: number) => new AppError("too_many_profiles", `At most ${max} profiles per user.`, 429),
  insufficientCredits: () => new AppError("insufficient_credits", "No credit minutes left. Top up via x402.", 402),
  forbidden: () => new AppError("forbidden", "This API key cannot access that profile.", 403),
};
