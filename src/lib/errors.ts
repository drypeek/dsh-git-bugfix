export class FixerError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'FixerError'
    this.code = code
  }
}
