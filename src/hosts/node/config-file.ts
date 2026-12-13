import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveConfig, type MuseConfig } from "../../core/config.ts";

export const CONFIG_PATH = resolve(process.cwd(), "mymuse.config.json");

/** Read `mymuse.config.json` and merge it over the defaults. A missing file is not an error. */
export async function loadConfig(path = CONFIG_PATH): Promise<MuseConfig> {
	try {
		const text = await readFile(path, "utf8");
		return resolveConfig(JSON.parse(text) as unknown);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolveConfig({});
		throw error;
	}
}
