import { Model, Plugin, Provider } from "@opencode/plugin"

interface Options {
  providerID?: string
  providerName?: string
  baseURL?: string
  apiKey?: string
  package?: string
  minRefreshSeconds?: number
  defaultContext?: number
  includeHiddenAuto?: boolean
  autoContext?: number
  autoOutput?: number
}

interface RegistryModel {
  id?: string
  model_type?: string
  mode?: string
  variant_of?: string
  context_window?: number
  max_input_tokens?: number
  supports_function_calling?: boolean
  supports_vision?: boolean
}

export default Plugin.define({
  id: "obleth-discovery",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const providerID = Provider.ID.make(options.providerID ?? "obleth")
    const base = (options.baseURL ?? process.env.OBLETH_BASE_URL ?? "").replace(/\/+$/, "")
    const key = options.apiKey ?? process.env.OBLETH_API_KEY
    if (!base) throw new Error("obleth-discovery: set options.baseURL or OBLETH_BASE_URL (e.g. https://example.com/v1)")

    const minRefreshMs = Math.max(300, options.minRefreshSeconds ?? 300) * 1000
    const defaultContext = options.defaultContext ?? 131072
    const includeAuto = options.includeHiddenAuto ?? true

    const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {}

    const load = async (): Promise<RegistryModel[]> => {
      const res = await fetch(`${base}/models`, { headers })
      if (!res.ok) throw new Error(`obleth-discovery: GET ${base}/models returned ${res.status}`)
      const body = (await res.json()) as { data?: RegistryModel[] }
      return (body.data ?? []).filter((m) => {
        if (m.variant_of) return false
        const type = m.model_type ?? m.mode ?? "chat"
        return type === "chat" && typeof m.id === "string" && m.id.length > 0
      })
    }

    const toModel = (m: RegistryModel) => {
      const context = Math.trunc(m.context_window ?? m.max_input_tokens ?? defaultContext)
      return {
        ...Model.Info.default(providerID, Model.ID.make(m.id!)),
        name: m.id!,
        capabilities: {
          tools: Boolean(m.supports_function_calling),
          input: m.supports_vision ? ["text", "image"] : ["text"],
          output: ["text"],
        },
        limit: { context, output: Math.max(context - 1, 1) },
      }
    }

    const hiddenAuto = () => ({
      ...Model.Info.default(providerID, Model.ID.make("auto")),
      name: "auto",
      limit: {
        context: options.autoContext ?? 262144,
        output: options.autoOutput ?? 262143,
      },
    })

    const build = async () => {
      const found = await load()
      const byID = new Map<string, ReturnType<typeof toModel> | ReturnType<typeof hiddenAuto>>()
      if (includeAuto) byID.set("auto", hiddenAuto())
      for (const m of found) {
        const mapped = toModel(m)
        if (!byID.has(mapped.id)) byID.set(mapped.id, mapped)
      }
      return [...byID.values()]
    }

    const info = () => ({
      ...Provider.Info.empty(providerID),
      name: options.providerName ?? "obleth",
      activation: "enabled" as const,
      package: options.package ?? "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: base, ...(key ? { apiKey: key } : {}) },
    })

    let models = await build()
    let lastFetch = Date.now()
    console.error(`obleth-discovery: registered ${models.length} model(s) from ${base}`)

    await ctx.provider.transform((editor) => {
      editor.add({ info: info(), models })
    })

    const refresh = async (force: boolean) => {
      const now = Date.now()
      if (!force && now - lastFetch < minRefreshMs) return "throttled" as const
      try {
        const next = await build()
        models = next
        lastFetch = Date.now()
        await ctx.provider.reload()
        console.error(`obleth-discovery: registry refreshed (${models.length} model(s))`)
        return "refreshed" as const
      } catch (err) {
        console.error("obleth-discovery: refresh failed; keeping last registry", err)
        return "failed" as const
      }
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: "obleth-refresh",
        description: "Refresh the obleth model registry now (forces a fetch)",
        execute: async () => {
          await refresh(true)
        },
      })
    })

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const _event of ctx.event.subscribe({ types: ["session.created"], signal: controller.signal })) {
          await refresh(false)
        }
      } catch (err) {
        if (!controller.signal.aborted) console.error("obleth-discovery: event stream ended", err)
      }
    })()

    return () => controller.abort()
  },
})
