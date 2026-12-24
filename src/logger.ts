import { Logger as TsLogger } from 'tslog';

import { callerLocation, type SourceLocation } from './caller.ts';
import { currentContext, runInContext, setContextRequestId } from './context.ts';
import { levelRank, type LogLevel, resolveLevel } from './levels.ts';
import { Serializer } from './serialize.ts';
import { type Headers, traceIdFromHeaders } from './trace.ts';
import { GcpLoggingTransport, type LogRecord, type Transport } from './transports/gcpLogging.ts';

export interface TransportSettings {
  provider: 'gcpLogging';
  minLevel?: LogLevel;
  enabled?: boolean;
  options?: { projectId?: string };
}

export interface LoggerSettings {
  name: string;
  minLevel?: LogLevel;
  displayRequestId?: boolean;
  suppressStdOutput?: boolean;
  mask?: { keys?: string[] };
  transports?: TransportSettings[];
}

interface PendingLine {
  requestId: string | undefined;
  location: SourceLocation;
}

export class Logger {
  readonly #name: string;
  readonly #stdoutRank: number;
  readonly #displayRequestId: boolean;
  readonly #serializer: Serializer;
  readonly #transports: Transport[];
  readonly #pretty: TsLogger<unknown> | undefined;
  #pending: PendingLine | undefined;

  constructor(settings: LoggerSettings) {
    this.#name = typeof settings.name === 'string' ? settings.name : '';
    this.#stdoutRank = levelRank(resolveLevel(settings.minLevel));
    this.#displayRequestId = settings.displayRequestId !== false;
    this.#serializer = new Serializer(Array.isArray(settings.mask?.keys) ? settings.mask.keys : []);
    this.#transports = (settings.transports ?? [])
      .filter(transport => transport.enabled === true && transport.provider === 'gcpLogging')
      .map(transport => new GcpLoggingTransport(resolveLevel(transport.minLevel), transport.options));
    this.#pretty = settings.suppressStdOutput === true ? undefined : this.#createPretty();
  }

  silly(...args: unknown[]): void {
    this.#emit('silly', args, this.silly);
  }

  trace(...args: unknown[]): void {
    this.#emit('trace', args, this.trace);
  }

  debug(...args: unknown[]): void {
    this.#emit('debug', args, this.debug);
  }

  info(...args: unknown[]): void {
    this.#emit('info', args, this.info);
  }

  warn(...args: unknown[]): void {
    this.#emit('warn', args, this.warn);
  }

  error(...args: unknown[]): void {
    this.#emit('error', args, this.error);
  }

  fatal(...args: unknown[]): void {
    this.#emit('fatal', args, this.fatal);
  }

  setContextMiddleware = (
    req: { headers: Record<string, string | string[] | undefined> },
    res: unknown,
    next: () => void,
  ): void => {
    void res;
    runInContext(next, { traceId: traceIdFromHeaders(req?.headers as Headers | undefined) });
  };

  setContextBlock = <T>(fn: () => T): T => runInContext(fn);

  setAsyncContextBlock = <T>(fn: () => Promise<T>): Promise<T> => runInContext(fn);

  setRequestId = (id?: string): void => {
    setContextRequestId(typeof id === 'string' ? id : undefined);
  };

  getRequestId = (): string | undefined => currentContext()?.requestId;

  #emit(level: LogLevel, args: unknown[], skip: (...args: never[]) => unknown): void {
    try {
      const rank = levelRank(level);
      const toStdout = this.#pretty !== undefined && rank >= this.#stdoutRank;
      const sinks = this.#transports.filter(transport => rank >= levelRank(transport.minLevel));
      if (!toStdout && sinks.length === 0) return;

      const safe = args.map(arg => this.#serializer.toSafe(arg));
      const context = currentContext();
      const location = callerLocation(skip);

      if (toStdout) this.#printPretty(level, safe, context?.requestId, location);
      if (sinks.length === 0) return;

      const record: LogRecord = {
        level,
        message: this.#serializer.messageOf(args, safe[0]),
        data: safe.map(value => value ?? null),
        requestId: context?.requestId,
        traceId: context?.traceId,
        location,
      };
      for (const sink of sinks) {
        try {
          sink.write(record);
        } catch {
          continue;
        }
      }
    } catch {
      return;
    }
  }

  #printPretty(level: LogLevel, safe: unknown[], requestId: string | undefined, location: SourceLocation): void {
    if (!this.#pretty) return;
    this.#pending = { requestId, location };
    try {
      this.#pretty.log(levelRank(level), level.toUpperCase(), ...safe);
    } finally {
      this.#pending = undefined;
    }
  }

  #createPretty(): TsLogger<unknown> {
    return new TsLogger({
      type: 'pretty',
      name: this.#name || undefined,
      minLevel: 0,
      stack: { capture: 'off' },
      pretty: {
        template:
          '{{yyyy}}-{{mm}}-{{dd}} {{hh}}:{{MM}}:{{ss}}.{{ms}}\t{{logLevelName}}\t[{{name}}{{kbRequestId}} {{kbLocation}}]\t',
        placeholders: {
          kbRequestId: () => {
            const requestId = this.#pending?.requestId;
            return this.#displayRequestId && requestId ? ` ${requestId}` : '';
          },
          kbLocation: () => {
            const location = this.#pending?.location;
            return location ? `${location.file}:${location.line}` : '';
          },
        },
      },
    });
  }
}
