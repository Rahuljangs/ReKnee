export class DomainError extends Error {
  constructor(public readonly status:number, public readonly code:string, message:string, public readonly retryAt?:string) { super(message); this.name='DomainError'; }
}
