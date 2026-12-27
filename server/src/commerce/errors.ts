/** A business-rule rejection. `code` is stable for clients; `message` is safe to show to users. */
export class DomainError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}
