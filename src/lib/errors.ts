/** An expected failure with a stable code. MCP and REST both turn it into a structured error. */
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
    public status = 400,
  ) {
    super(message);
  }
}
