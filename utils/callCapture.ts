import type { SttSession } from './speechToText';

export class CallCapture {
  private take?: AbortController;
  private session?: SttSession;

  begin() {
    this.discard();
    this.take = new AbortController();
    return this.take.signal;
  }

  attach(signal: AbortSignal, session: SttSession) {
    if (signal.aborted) session.cancel?.();
    else this.session = session;
  }

  finish() {
    const session = this.session;
    if (!session) {
      this.discard();
      return false;
    }
    this.session = undefined;
    session.stop();
    return true;
  }

  ended() {
    this.session = undefined;
  }

  discard() {
    this.take?.abort();
    this.session?.cancel?.();
    this.session = undefined;
  }
}
