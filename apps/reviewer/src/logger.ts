export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void
  warn(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

type Sink = Pick<Console, 'log' | 'warn' | 'error'>

export function createLogger(scope: string, sink: Sink = console): Logger {
  const write = (
    level: 'info' | 'warn' | 'error',
    event: string,
    fields?: Record<string, unknown>,
  ) => {
    const record = {
      ts: new Date().toISOString(),
      level,
      scope,
      event,
      ...fields,
    }
    if (level === 'error') sink.error(JSON.stringify(record))
    else if (level === 'warn') sink.warn(JSON.stringify(record))
    else sink.log(JSON.stringify(record))
  }

  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  }
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}
