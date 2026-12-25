import { createContext, runInContext } from 'node:vm'
import { Context, type Plugin } from '@deepseek-ai/cordis'
import { defineTool, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

const VM_TIMEOUT_MS = 5_000
const FORBIDDEN_GLOBALS = ['require', 'fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] as const

const CONTEXT_VERBS = new Set([
  'effect', 'on', 'once', 'provide',
  'timeout', 'interval', 'setTimeout', 'setInterval', 'throttle', 'debounce',
])
const CONTEXT_TIMER_VERBS = new Set([
  'timeout', 'interval', 'setTimeout', 'setInterval', 'throttle', 'debounce',
])

const SANDBOX_BOOTSTRAP = String.raw`(function bootstrapSandbox(hostCall, scopeName, unavailableLabel, forbiddenGlobals) {
  const vmObject = Object
  const vmCreate = vmObject.create
  const vmFreeze = vmObject.freeze
  const vmAssign = vmObject.assign
  const vmError = Error
  const vmTypeError = TypeError
  const vmJSON = JSON
  const vmProxy = Proxy
  const vmReflect = Reflect
  const vmPromise = Promise
  const vmArray = Array
  const vmMap = Map
  const vmString = String
  const vmNumber = Number
  const vmBoolean = Boolean

  function safeJsonStringify(value) {
    return vmJSON.stringify(value)
  }

  function safeJsonParse(text) {
    return vmJSON.parse(text)
  }

  function callHost(op, a, b, c) {
    const raw = hostCall(op, a, b, c)
    const parsed = safeJsonParse(raw)
    if (!parsed || parsed.ok !== true) {
      const message = parsed && typeof parsed.message === 'string' ? parsed.message : 'host sandbox call failed'
      const kind = parsed && parsed.errorKind === 'type' ? vmTypeError : vmError
      throw new kind(message)
    }
    return parsed.value
  }

  function formatConsoleArg(arg) {
    if (arg === null || typeof arg === 'string' || typeof arg === 'number' || typeof arg === 'boolean') return arg
    if (arg === undefined) return 'undefined'
    if (arg instanceof vmError) return arg.stack || arg.message || vmString(arg)
    try {
      return safeJsonParse(safeJsonStringify(arg))
    } catch {
      return vmString(arg)
    }
  }

  function makeConsoleMethod(level) {
    return function (...args) {
      const formatted = args.map(formatConsoleArg)
      callHost('console', level, safeJsonStringify(formatted))
    }
  }

  const vmConsole = vmCreate(null)
  vmConsole.log = makeConsoleMethod('log')
  vmConsole.info = makeConsoleMethod('info')
  vmConsole.warn = makeConsoleMethod('warn')
  vmConsole.error = makeConsoleMethod('error')
  vmFreeze(vmConsole)

  const vmHandle = function handle(method, fn) {
    if (typeof method !== 'string' || typeof fn !== 'function') {
      throw new vmError('harness.handle(method, fn) received invalid arguments')
    }
    const handleId = callHost('handle', method, fn)
    return function unsubscribe() {
      callHost('unhandle', handleId)
    }
  }

  const vmHarness = vmFreeze(vmAssign(vmCreate(null), { handle: vmHandle }))

  const vmDefineTool = function defineTool(options) {
    if (options === null || typeof options !== 'object') {
      throw new vmTypeError('defineTool requires an options object')
    }
    if (options.output === null || typeof options.output !== 'object' || typeof options.output.render !== 'function') {
      throw new vmTypeError('defineTool requires output.render function')
    }
    if (typeof options.execute !== 'function') {
      throw new vmTypeError('defineTool requires execute function')
    }
    const specJson = safeJsonStringify({
      name: options.name,
      description: options.description,
      parameters: options.parameters,
      outputSchema: options.output.schema,
      ...(options.deferLoading === true ? { deferLoading: true } : {}),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    })
    const normalized = callHost('defineToolSpec', specJson)
    const userExecute = options.execute
    const userRender = options.output.render
    const userPresentationMeta = options.output.presentationMeta
    const userProjectContent = options.projectContent
    const userFinalizeContent = options.finalizeContent
    const userPresentCall = options.presentCall
    const userPresentResult = options.presentResult
    const userIsConcurrencySafe = options.isConcurrencySafe

    const validateArgs = function (args) {
      return callHost('validateToolArgs', safeJsonStringify(normalized.parameters), safeJsonStringify(args === undefined ? null : args))
    }

    const output = {
      schema: normalized.outputSchema,
      render: function (args, value) {
        return userRender(args, value)
      },
      ...(typeof userPresentationMeta === 'function'
        ? {
            presentationMeta: function (args, value) {
              return userPresentationMeta(args, value)
            },
          }
        : {}),
    }

    const tool = {
      name: normalized.name,
      description: normalized.description,
      parameters: normalized.parameters,
      output,
      ...(normalized.deferLoading === true ? { deferLoading: true } : {}),
      ...(normalized.timeoutMs === undefined ? {} : { timeoutMs: normalized.timeoutMs }),
      execute: async function (args, exec) {
        const violations = validateArgs(args)
        if (vmArray.isArray(violations) && violations.length > 0) {
          throw new vmError('Tool arguments failed schema validation: ' + safeJsonStringify(violations))
        }
        return await userExecute(args, exec)
      },
    }
    if (typeof userProjectContent === 'function') {
      tool.projectContent = function (exec, result) { return userProjectContent(exec, result) }
    }
    if (typeof userFinalizeContent === 'function') {
      tool.finalizeContent = function (exec, result) { return userFinalizeContent(exec, result) }
    }
    if (typeof userPresentCall === 'function') {
      tool.presentCall = function (args) {
        const violations = validateArgs(args)
        if (vmArray.isArray(violations) && violations.length > 0) return undefined
        return userPresentCall(args)
      }
    }
    if (typeof userPresentResult === 'function') {
      tool.presentResult = function (args, result) {
        const violations = validateArgs(args)
        if (vmArray.isArray(violations) && violations.length > 0) return undefined
        return userPresentResult(args, result)
      }
    }
    if (typeof userIsConcurrencySafe === 'function') {
      tool.isConcurrencySafe = function (args) {
        const violations = validateArgs(args)
        if (vmArray.isArray(violations) && violations.length > 0) return false
        return vmBoolean(userIsConcurrencySafe(args))
      }
    }
    return tool
  }

  function decodeBridgeDescriptor(descriptor) {
    if (descriptor === null || descriptor === undefined) return undefined
    if (descriptor.kind === 'undefined') return undefined
    if (descriptor.kind === 'toolsFacade') return toolsFacadesByCtxId.get(descriptor.ctxId)
    if (descriptor.kind === 'json') return descriptor.value
    if (descriptor.kind === 'service') return makeServiceProxy(descriptor.handleId)
    if (descriptor.kind === 'function') {
      const fnId = descriptor.handleId
      return function (...args) {
        return unwrapCallResult(callHost('invokeFn', fnId, args))
      }
    }
    return undefined
  }

  function unwrapCallResult(result) {
    if (result && result.kind === 'promise') {
      return new vmPromise(function (resolve, reject) {
        callHost('awaitPromise', result.handleId, function (okFlag, payloadJson) {
          const parsed = safeJsonParse(payloadJson)
          if (okFlag) resolve(decodeBridgeDescriptor(parsed))
          else reject(new vmError(parsed && typeof parsed.message === 'string' ? parsed.message : 'async host error'))
        })
      })
    }
    return decodeBridgeDescriptor(result)
  }

  function makeServiceProxy(serviceId) {
    return new vmProxy(vmCreate(null), {
      get: function (_target, property) {
        if (typeof property !== 'string') return undefined
        const descriptor = callHost('serviceGet', serviceId, property)
        if (descriptor && descriptor.kind === 'method') {
          return function (...args) {
            return unwrapCallResult(callHost('serviceCall', serviceId, property, args))
          }
        }
        return decodeBridgeDescriptor(descriptor)
      },
      set: function () {
        throw new vmError(scopeName + ' service is read-only')
      },
    })
  }

  const toolsFacadesByCtxId = new vmMap()

  function createContextProxy(ctxId) {
    const toolsObj = vmFreeze(vmAssign(vmCreate(null), {
      register: function (tool) {
        return decodeBridgeDescriptor(callHost('ctxToolsRegister', ctxId, tool))
      },
      schemas: function () {
        return decodeBridgeDescriptor(callHost('ctxToolsSchemas', ctxId))
      },
      get: function (toolName) {
        return decodeBridgeDescriptor(callHost('ctxToolsGet', ctxId, toolName))
      },
    }))
    toolsFacadesByCtxId.set(ctxId, toolsObj)

    return new vmProxy(vmCreate(null), {
      get: function (_target, property) {
        if (property === 'tools') return toolsObj
        if (property === 'get') {
          return function (name) {
            if (name === 'tools') return toolsObj
            return decodeBridgeDescriptor(callHost('ctxRead', ctxId, name, false))
          }
        }
        if (typeof property !== 'string') return undefined
        if (callHost('ctxIsVerb', property) === true) {
          return function (...args) {
            return unwrapCallResult(callHost('ctxVerb', ctxId, property, args))
          }
        }
        return decodeBridgeDescriptor(callHost('ctxRead', ctxId, property, true))
      },
      set: function () {
        throw new vmError(scopeName + ' ctx is read-only')
      },
    })
  }

  globalThis.console = vmConsole
  globalThis.defineTool = vmDefineTool
  globalThis.harness = vmHarness
  globalThis.process = undefined
  globalThis.Buffer = undefined

  for (let i = 0; i < forbiddenGlobals.length; i += 1) {
    const name = forbiddenGlobals[i]
    globalThis[name] = function unavailableGlobal() {
      throw new vmError(name + ' is unavailable in ' + unavailableLabel)
    }
  }

  return vmFreeze({
    createContextProxy: createContextProxy,
  })
})`

export interface SandboxedHostEvaluation {
  plugin: Plugin
}

export interface EvaluateSandboxedHostOptions {
  code: string
  contextName: string
  scopeLabel: string
  unavailableLabel: string
  consolePrefix: string
  filename: string
  handle: (method: unknown, fn: unknown) => () => void
  serviceNotInjectedMessage: (name: string) => string
  readOnlyMessage: string
}

function isPlainJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isPlainJsonValue)
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
    return Object.values(value as Record<string, unknown>).every(isPlainJsonValue)
  }
  return false
}

function safeJsonClone(value: unknown): unknown {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value)) as unknown
}

export function isCordisPluginValue(value: unknown): value is Plugin {
  return typeof value === 'function'
    || (typeof value === 'object' && value !== null && typeof (value as { apply?: unknown }).apply === 'function')
}

export async function evaluateSandboxedHost(
  options: EvaluateSandboxedHostOptions,
): Promise<SandboxedHostEvaluation> {
  const unsubById = new Map<number, () => void>()
  const contextsById = new Map<number, Context>()
  const servicesById = new Map<number, { value: object; name: string }>()
  const functionsById = new Map<number, (...args: unknown[]) => unknown>()
  const promisesById = new Map<number, Promise<unknown>>()
  let nextHandleId = 0

  const storeValue = (value: unknown, serviceName: string): Record<string, unknown> => {
    if (value === undefined) return { kind: 'undefined' }
    if (value instanceof Context) {
      throw new Error(`service "${serviceName}" resolved to a forbidden Context`)
    }
    if (typeof value === 'function') {
      const id = ++nextHandleId
      functionsById.set(id, value as (...args: unknown[]) => unknown)
      return { kind: 'function', handleId: id }
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      return { kind: 'json', value }
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? { kind: 'json', value } : { kind: 'undefined' }
    }
    if (typeof value === 'object') {
      if (isPlainJsonValue(value)) {
        return { kind: 'json', value: safeJsonClone(value) }
      }
      const id = ++nextHandleId
      servicesById.set(id, { value, name: serviceName })
      return { kind: 'service', handleId: id }
    }
    return { kind: 'undefined' }
  }

  const wrapReturnValue = (value: unknown, serviceName: string): Record<string, unknown> => {
    if (value instanceof Promise) {
      const guardedPromise = value.then(resolved => {
        if (resolved instanceof Context) {
          throw new Error(`service "${serviceName}" returned a forbidden Context`)
        }
        return resolved
      })
      const id = ++nextHandleId
      promisesById.set(id, guardedPromise)
      return { kind: 'promise', handleId: id }
    }
    return storeValue(value, serviceName)
  }

  const readService = (ctx: Context, name: string, declarationRequired: boolean): Record<string, unknown> => {
    if (declarationRequired) {
      const declared = new Set(Object.keys(ctx.fiber?.inject ?? {}))
      if (!declared.has(name)) {
        throw new Error(options.serviceNotInjectedMessage(name))
      }
    }
    const service = ctx.get(name)
    return storeValue(service, name)
  }

  const hostCall = (op: unknown, a: unknown, b: unknown, c: unknown): string => {
    try {
      switch (op) {
        case 'console': {
          const level = a === 'info' || a === 'warn' || a === 'error' ? a : 'log'
          const args = typeof b === 'string' ? JSON.parse(b) as unknown[] : []
          console[level](options.consolePrefix, ...args)
          return JSON.stringify({ ok: true, value: null })
        }
        case 'handle': {
          const unsub = options.handle(a, b)
          const id = ++nextHandleId
          unsubById.set(id, unsub)
          return JSON.stringify({ ok: true, value: id })
        }
        case 'unhandle': {
          if (typeof a === 'number') {
            const unsub = unsubById.get(a)
            if (unsub !== undefined) {
              unsubById.delete(a)
              unsub()
            }
          }
          return JSON.stringify({ ok: true, value: null })
        }
        case 'defineToolSpec': {
          if (typeof a !== 'string') throw new TypeError('defineTool spec must be JSON')
          const spec = JSON.parse(a) as {
            name: string
            description: string
            parameters: Record<string, unknown>
            outputSchema: Record<string, unknown>
            deferLoading?: boolean
            timeoutMs?: number
          }
          const defineToolUntyped = defineTool as unknown as (options: Record<string, unknown>) => {
            name: string
            description: string
            parameters: unknown
            output: { schema: unknown }
            deferLoading?: boolean
            timeoutMs?: number
          }
          const normalized = defineToolUntyped({
            name: spec.name,
            description: spec.description,
            parameters: spec.parameters,
            output: { schema: spec.outputSchema, render: () => [] },
            ...(spec.deferLoading === true ? { deferLoading: true } : {}),
            ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
            execute: async () => undefined,
          })
          return JSON.stringify({
            ok: true,
            value: {
              name: normalized.name,
              description: normalized.description,
              parameters: normalized.parameters,
              outputSchema: normalized.output.schema,
              ...(normalized.deferLoading === true ? { deferLoading: true } : {}),
              ...(normalized.timeoutMs === undefined ? {} : { timeoutMs: normalized.timeoutMs }),
            },
          })
        }
        case 'validateToolArgs': {
          const schema = typeof a === 'string' ? JSON.parse(a) as Parameters<typeof validateJsonSchemaValue>[0] : {}
          const args = typeof b === 'string' ? JSON.parse(b) as unknown : undefined
          const violations = validateJsonSchemaValue(schema, args, '')
          return JSON.stringify({ ok: true, value: violations })
        }
        case 'ctxIsVerb': {
          return JSON.stringify({ ok: true, value: typeof a === 'string' && CONTEXT_VERBS.has(a) })
        }
        case 'ctxRead': {
          const ctxId = Number(a)
          const ctx = contextsById.get(ctxId)
          if (ctx === undefined) throw new Error('sandbox context is unavailable')
          const serviceName = String(b)
          if (serviceName === 'tools') return JSON.stringify({ ok: true, value: { kind: 'toolsFacade', ctxId } })
          return JSON.stringify({ ok: true, value: readService(ctx, serviceName, c === true) })
        }
        case 'ctxVerb': {
          const ctx = contextsById.get(Number(a))
          if (ctx === undefined) throw new Error('sandbox context is unavailable')
          const verb = String(b)
          if (!CONTEXT_VERBS.has(verb)) throw new Error(`verb "${verb}" is unavailable`)
          if (CONTEXT_TIMER_VERBS.has(verb)) {
            const declared = new Set(Object.keys(ctx.fiber?.inject ?? {}))
            if (!declared.has('timer')) throw new Error('timer service is not injected')
          }
          const args = Array.isArray(c) ? c : []
          const target = ctx[verb as keyof Context] as (...values: unknown[]) => unknown
          return JSON.stringify({ ok: true, value: wrapReturnValue(Reflect.apply(target, ctx, args), verb) })
        }
        case 'ctxToolsRegister': {
          const ctx = contextsById.get(Number(a))
          if (ctx === undefined) throw new Error('sandbox context is unavailable')
          const result = ctx.tools.register(b as Parameters<typeof ctx.tools.register>[0])
          return JSON.stringify({ ok: true, value: wrapReturnValue(result, 'tools') })
        }
        case 'ctxToolsSchemas': {
          const ctx = contextsById.get(Number(a))
          if (ctx === undefined) throw new Error('sandbox context is unavailable')
          return JSON.stringify({ ok: true, value: { kind: 'json', value: safeJsonClone(ctx.tools.schemas(ctx)) } })
        }
        case 'ctxToolsGet': {
          const ctx = contextsById.get(Number(a))
          if (ctx === undefined) throw new Error('sandbox context is unavailable')
          const found = ctx.tools.schemas(ctx).find(schema => schema.name === String(b))
          return JSON.stringify({
            ok: true,
            value: found === undefined ? { kind: 'undefined' } : { kind: 'json', value: safeJsonClone(found) },
          })
        }
        case 'serviceGet': {
          const entry = servicesById.get(Number(a))
          if (entry === undefined) throw new Error('sandbox service is unavailable')
          const property = String(b)
          const member = Reflect.get(entry.value, property, entry.value) as unknown
          if (typeof member === 'function') {
            return JSON.stringify({ ok: true, value: { kind: 'method' } })
          }
          return JSON.stringify({ ok: true, value: storeValue(member, entry.name) })
        }
        case 'serviceCall': {
          const entry = servicesById.get(Number(a))
          if (entry === undefined) throw new Error('sandbox service is unavailable')
          const property = String(b)
          const member = Reflect.get(entry.value, property, entry.value) as unknown
          if (typeof member !== 'function') throw new TypeError(`service "${entry.name}.${property}" is not a function`)
          const args = Array.isArray(c) ? c : []
          return JSON.stringify({ ok: true, value: wrapReturnValue(Reflect.apply(member, entry.value, args), entry.name) })
        }
        case 'invokeFn': {
          const fn = functionsById.get(Number(a))
          if (fn === undefined) throw new Error('sandbox function is unavailable')
          const args = Array.isArray(b) ? b : []
          return JSON.stringify({ ok: true, value: wrapReturnValue(Reflect.apply(fn, undefined, args), 'function') })
        }
        case 'awaitPromise': {
          const promise = promisesById.get(Number(a))
          const settle = b as (okFlag: boolean, payloadJson: string) => void
          if (promise === undefined || typeof settle !== 'function') {
            return JSON.stringify({ ok: false, message: 'sandbox promise is unavailable' })
          }
          promisesById.delete(Number(a))
          promise.then(
            resolved => {
              try {
                settle(true, JSON.stringify(storeValue(resolved, 'async')))
              } catch (err) {
                settle(false, JSON.stringify({ message: err instanceof Error ? err.message : String(err) }))
              }
            },
            err => {
              settle(false, JSON.stringify({ message: err instanceof Error ? err.message : String(err) }))
            },
          )
          return JSON.stringify({ ok: true, value: null })
        }
        default:
          throw new Error(`unknown sandbox bridge operation: ${String(op)}`)
      }
    } catch (error) {
      return JSON.stringify({
        ok: false,
        errorKind: error instanceof TypeError ? 'type' : 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const sandbox = Object.create(null) as Record<string, unknown>
  createContext(sandbox, {
    name: options.contextName,
    codeGeneration: { strings: false, wasm: false },
  })
  const bootstrap = runInContext(SANDBOX_BOOTSTRAP, sandbox, {
    timeout: VM_TIMEOUT_MS,
    filename: `${options.filename}:bootstrap`,
  }) as (
    bridge: typeof hostCall,
    scopeName: string,
    unavailableLabel: string,
    forbiddenGlobals: readonly string[],
  ) => { createContextProxy(ctxId: number): Context }
  const { createContextProxy } = bootstrap(
    hostCall,
    options.scopeLabel,
    options.unavailableLabel,
    FORBIDDEN_GLOBALS,
  )

  const evaluated: unknown = await Promise.resolve(runInContext(`(async () => {\n${options.code}\n})()`, sandbox, {
    timeout: VM_TIMEOUT_MS,
    filename: options.filename,
  }))

  if (!isCordisPluginValue(evaluated)) {
    throw new Error(`${options.scopeLabel} host code did not return a Cordis plugin`)
  }

  const wrapContext = (ctx: Context): Context => {
    const id = ++nextHandleId
    contextsById.set(id, ctx)
    return createContextProxy(id)
  }

  const guardedPlugin: Plugin = typeof evaluated === 'function'
    ? { apply: (ctx: Context, config?: unknown) => (evaluated as (ctx: Context, config?: unknown) => unknown)(wrapContext(ctx), config) }
    : {
        ...evaluated,
        apply: (ctx: Context, config?: unknown) =>
          (evaluated as { apply(ctx: Context, config?: unknown): unknown }).apply(wrapContext(ctx), config),
      }

  return { plugin: guardedPlugin }
}
