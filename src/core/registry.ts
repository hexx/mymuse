import {
	createRegistry,
	type Extension,
	type Registry,
} from "@earendil-works/pi-durable";
import type { MuseConfig } from "./config.ts";
import { memoryExtension } from "./extensions/memory.ts";
import { museToolsExtension } from "./extensions/muse-tools.ts";
import { personaExtension } from "./extensions/persona.ts";
import { policyExtension } from "./extensions/policy.ts";
import { createMcpExtension } from "./mcp/bridge.ts";
import type { ToolSource } from "./mcp/contract.ts";

/**
 * Everything Muse is, as pi extensions: who it is, what it remembers, what it
 * may do, and the tools it has. Both hosts build this same registry, so a host
 * cannot grant itself a capability the other one does not have.
 */
export async function createMuseRegistry(
	config: MuseConfig,
	sources: readonly ToolSource[],
	extra: readonly Extension[] = [],
): Promise<Registry> {
	const registry = createRegistry();
	registry.install(personaExtension(config));
	registry.install(memoryExtension());
	registry.install(policyExtension(config));
	registry.install(museToolsExtension(config));
	registry.install(await createMcpExtension(sources, config));
	for (const extension of extra) registry.install(extension);
	return registry;
}
