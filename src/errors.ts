export class PluginError extends Error {
  readonly code: 'action_failed' | 'invalid_params'

  constructor(code: 'action_failed' | 'invalid_params', message: string) {
    super(message)
    this.name = 'PluginError'
    this.code = code
  }
}

/** Drop a session token if a CLI or an API error echoed it. */
export function redact(text: string, secret: string): string {
  if (!secret) return text
  return text.split(secret).join('[redacted]')
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'Something went wrong.'
}
