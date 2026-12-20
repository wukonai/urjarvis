/**
 * Registers the orchestrator coordinator tools on `ctx.tools` so built-in URJARVIS agents
 * (using BYOK, local LLM, or Cloud models) have 100% parity with external-agent coordinators.
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ParameterPropertySpec, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { OrchestratorToolSpec } from './mcp-server.ts'

type LocalJson = string | number | boolean | null | LocalJson[] | { [key: string]: LocalJson }

function toJsonValue(value: unknown): LocalJson {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map(item => toJsonValue(item))
  if (typeof value === 'object') {
    const out: Record<string, LocalJson> = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toJsonValue(v)
    }
    return out
  }
  return null
}

function toParameterProperty(prop: Record<string, unknown>, isRequired: boolean): ParameterPropertySpec | undefined {
  const description = typeof prop.description === 'string' ? prop.description : undefined
  const base = description === undefined ? {} : { description }
  const req = isRequired ? { required: true as const } : {}
  const enumVals = Array.isArray(prop.enum) ? prop.enum.filter((v): v is string => typeof v === 'string') : undefined
  switch (prop.type) {
    case 'string':
      return { type: 'string', ...base, ...enumVals === undefined ? {} : { enum: enumVals }, ...req }
    case 'number':
      return { type: 'number', ...base, ...req }
    case 'boolean':
      return { type: 'boolean', ...base, ...req }
    case 'array':
      return { type: 'array', items: { type: 'string' }, ...base, ...req }
    case 'object':
      return { type: 'object', additionalProperties: true, ...base, ...req }
    default:
      return undefined
  }
}

/**
 * Register every coordinator-role orchestrator tool on `ctx.tools`.
 * @param ctx - Cordis host context providing the tools service.
 * @param specs - tool specifications shared with MCP.
 * @param getDefaultCwd - fallback working directory for tool calls.
 */
export function registerBuiltinOrchestratorTools(
  ctx: Context,
  specs: readonly OrchestratorToolSpec[],
  getDefaultCwd: () => string,
): void {
  const coordinatorSpecs = specs.filter(spec => spec.roles.includes('coordinator'))
  for (const spec of coordinatorSpecs) {
    const toolName = `orchestrator_${spec.name}`
    const properties = (spec.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>
    const required = new Set<string>(
      Array.isArray(spec.inputSchema.required)
        ? spec.inputSchema.required.filter((r): r is string => typeof r === 'string')
        : [],
    )
    const parameters: ParameterSchemaSpec = {}

    for (const [key, prop] of Object.entries(properties)) {
      const converted = toParameterProperty(prop, required.has(key))
      if (converted !== undefined) parameters[key] = converted
    }

    ctx.tools.register(defineTool({
      name: toolName,
      description: spec.description,
      parameters,
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const result = await spec.execute(args, {
          role: 'coordinator',
          defaultCwd: getDefaultCwd(),
        })
        return toJsonValue(result)
      },
      presentCall: args => ({ card: 'generic', title: toolName, rawInput: args }),
    }))
  }
}
